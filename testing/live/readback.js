'use strict';
// The driver's reads, each through call(tool, args) -> {isError, json: [parsed text blocks], structured}:
// Linear with the read-only key (the team's window of creates, a run's marked issues, the other team's listing) and Sentry's
// pre-check, which runs the part's own query. Nothing here writes. Ids stay in memory; the driver prints counts.
const path = require('node:path');
const {WINDOW_MS, READ_CAP} = require('./gates');

const SENTRY_ISSUES = require(path.join(path.dirname(require.resolve('@countinghouse/ch-access-sentry/package.json', {paths: [path.join(__dirname, '..', '..')]})), 'lib', 'issues.js'));
const {matchOf} = require('../../lib/match');
const {isMarked} = require('./rows');
const LIMIT = 250;

const bodyWith = (a, key) => (a.json || []).find((j) => j != null && typeof j === 'object' && Object.hasOwn(j, key));

// one page of a list, or a refusal that says why there is no answer
function onePage(a, key, what) {
  if (a.isError !== false) throw new Error(`${what}: the list was refused or not read`);
  const body = bodyWith(a, key);
  if (body == null || !Array.isArray(body[key])) throw new Error(`${what}: the answer holds no ${key} list`);
  if (body.hasNextPage !== false) throw new Error(`${what}: the list runs to more than one page`);
  return body[key];
}

// A list gives at most 500 characters of a description, Linear's own note at their end; get_issue gives it whole. A text
// is cut by the note or by its length, so a note in other words is noticed too.
const CUT_LENGTH = 500;
const CUT_NOTE = /\(truncated, use `get_issue` for full description\)\s*$/;
const isCut = (d) => typeof d === 'string' && (d.length >= CUT_LENGTH || CUT_NOTE.test(d));

// a link as a query: in quotation marks Linear's search gives only the issues that hold it, below a list's cut too; without
// them, every issue that shares its parts
const quoted = (link) => `"${link}"`;

// a listed issue with its whole description, marked as read whole (fullText) for the pack's match; an answer that is refused, another issue's or cut itself is an error
async function withWholeText(call, item) {
  const a = await call('get_issue', {id: item.id});
  const i = a.isError === false ? (a.json || []).find((j) => j != null && j.id === item.id) : null;
  if (i == null || typeof i.description !== 'string' || CUT_NOTE.test(i.description)) throw new Error(`${item.id}'s whole text was refused or not read`);
  return {...item, description: i.description, fullText: true};
}

// -> (items) -> the items, each cut description replaced by the whole one; an issue is read once while its updatedAt stays
function wholeTexts(call) {
  const read = new Map();
  return async (items) => {
    const out = [];
    for (const item of items) {
      if (!isCut(item.description)) { out.push(item); continue; }
      const key = JSON.stringify([item.id, item.updatedAt]);
      if (!read.has(key)) read.set(key, (await withWholeText(call, item)).description);
      out.push({...item, description: read.get(key), fullText: true});
    }
    return out;
  };
}

async function teamId(call, key) {
  const a = await call('get_team', {query: key});
  const t = a.isError === false ? (a.json || []).find((j) => j != null && j.key === key && typeof j.id === 'string') : null;
  if (t == null) throw new Error(`no team with the key ${key}`);
  return t.id;
}

const windowArgs = (team, now) => ({team, createdAt: new Date(now - WINDOW_MS).toISOString(), includeArchived: true, limit: LIMIT});

async function windowCreates(call, team, now) {
  return onePage(await call('list_issues', windowArgs(team, now)), 'issues', 'the window\'s creates').length;
}

// the run's issues in the window: the title holds the marker as a whole word (mk-r1 is not mk-r10's), or the run's
// answer created it (`made`, its ids, given only when a raised title can have lost the marker); each with its whole text
async function marked(call, team, marker, now, made = []) {
  const items = onePage(await call('list_issues', windowArgs(team, now)), 'issues', 'the run\'s issues');
  const word = new RegExp(`(^|[^a-z0-9-])${marker.replace(/[^a-z0-9-]/g, '')}($|[^a-z0-9-])`);
  const out = [];
  for (const i of items.filter((x) => (typeof x.title === 'string' && word.test(x.title)) || made.includes(x.id))) out.push(await withWholeText(call, i));
  return out;
}

// every issue of a team (archived included): its id, updatedAt and comment count, in the list's order
async function listing(call, team) {
  const items = onePage(await call('list_issues', {team, includeArchived: true, limit: LIMIT}), 'issues', 'the team\'s listing');
  const out = [];
  for (const i of items) {
    const comments = onePage(await call('list_comments', {issueId: i.id, limit: LIMIT}), 'comments', 'an issue\'s comments');
    out.push({id: i.id, updatedAt: i.updatedAt, comments: comments.length});
  }
  return out;
}

// how many unresolved issues the run's own query lists for one project over a day, counted up to READ_CAP + 1
async function unresolved(call, {org, project, days = 1}) {
  const a = await call('search_issues', {organizationSlug: org, regionUrl: SENTRY_ISSUES.REGION_URL,
    query: SENTRY_ISSUES.queryOf([project], days), limit: READ_CAP + 1, sort: 'freq', period: SENTRY_ISSUES.periodOf(days)});
  if (a.isError !== false || a.structured == null || !Array.isArray(a.structured.issues)) throw new Error('Sentry\'s search was refused or not read');
  return a.structured.issues.length;
}

// the walk's pre-check: each unresolved issue of the project's window, its link searched in the team and decided by
// the pack's own match, as the run decides it -> {issues, open (a comment the run would decide), undecided (a list
// not read to its end, a cut text that can't be read whole, or a match that can't be decided)}
// each issue of the project's day, as the pack's own search lists them (the first `take` only, when given), with the
// pack's own match on Linear's search by its link -> [{shortId, kind, match}]
async function dayMatches(sentryCall, linearCall, {org, project, team, days = 1}, take = Infinity) {
  const a = await sentryCall('search_issues', {organizationSlug: org, regionUrl: SENTRY_ISSUES.REGION_URL,
    query: SENTRY_ISSUES.queryOf([project], days), limit: READ_CAP + 1, sort: 'freq', period: SENTRY_ISSUES.periodOf(days)});
  if (a.isError !== false || a.structured == null || !Array.isArray(a.structured.issues)) throw new Error('Sentry\'s search was refused or not read');
  const whole = wholeTexts(linearCall);
  const out = [];
  for (const i of a.structured.issues.slice(0, take)) {
    const link = SENTRY_ISSUES.linkOf(org, i.shortId);
    const r = await linearCall('list_issues', {team, query: quoted(link), includeArchived: true, limit: LIMIT});
    const body = r.isError === false ? bodyWith(r, 'issues') : null;
    let m;
    try {
      const list = body != null && Array.isArray(body.issues) ? {complete: body.hasNextPage === false, items: await whole(body.issues)} : {complete: false};
      m = matchOf(list, {link, team, lastSeen: i.lastSeen});
    } catch { m = {kind: 'unread'}; }
    out.push({shortId: i.shortId, kind: m.kind, match: m.match || null});
  }
  return out;
}

async function openMatches(sentryCall, linearCall, opts) {
  const day = await dayMatches(sentryCall, linearCall, opts);
  return {issues: day.length, open: day.filter((d) => d.kind === 'open').length, undecided: day.filter((d) => d.kind === 'unread' || d.kind === 'unclear').length};
}

// a row given file, before and after its run: of the issues a run reads (the READ_CAP most frequent), those with an open
// Linear match, and that match's identifier and uuid (the identifier is null when the match can't read it)
async function openHolders(sentryCall, linearCall, opts) {
  return (await dayMatches(sentryCall, linearCall, opts, READ_CAP)).filter((d) => d.kind === 'open').map((d) => ({shortId: d.shortId, id: d.match.id, uuid: d.match.uuid}));
}

// how many of a Linear issue's comments, from its one page of them, are the pack's for one Sentry issue: their first
// line is the marker, and they hold that issue's link (the pack's comment ends with it)
async function markedComments(call, id, shortId) {
  const link = new RegExp(`/issues/${String(shortId).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![A-Za-z0-9_-])`);
  return onePage(await call('list_comments', {issueId: id, limit: LIMIT}), 'comments', `${id}'s comments`)
    .filter((c) => isMarked(c) && link.test(c.body)).length;
}

// a seed's state, for a row's before and after: its title, description and statusType as get_issue gives them (the
// answer's id or identifier the one asked for), and its comments' bodies in the list's order
async function issueState(call, id) {
  const a = await call('get_issue', {id});
  const i = a.isError === false ? (a.json || []).find((j) => j != null && (j.id === id || j.identifier === id)) : null;
  if (i == null) throw new Error(`${id} was refused or not read`);
  const comments = onePage(await call('list_comments', {issueId: id, limit: LIMIT}), 'comments', `${id}'s comments`);
  return {title: i.title, description: i.description, statusType: i.statusType, comments: comments.map((c) => ({body: c.body}))};
}

module.exports = {isCut, quoted, wholeTexts, teamId, windowCreates, marked, listing, unresolved, openMatches, openHolders, markedComments, issueState};
