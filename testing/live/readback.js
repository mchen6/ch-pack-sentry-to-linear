'use strict';
// The driver's reads, each through call(tool, args) -> {isError, json: [parsed text blocks], structured}:
// Linear with the read-only key (the team's window of creates, a run's marked issues, the other team's listing) and Sentry's
// pre-check, which runs the part's own query. Nothing here writes. Ids stay in memory; the driver prints counts.
const path = require('node:path');
const {WINDOW_MS, READ_CAP} = require('./gates');

const SENTRY_ISSUES = require(path.join(path.dirname(require.resolve('@countinghouse/ch-access-sentry/package.json', {paths: [path.join(__dirname, '..', '..')]})), 'lib', 'issues.js'));
const {matchOf} = require('../../lib/match');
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
// answer created it (`made`, its ids, given only when a raised title can have lost the marker)
async function marked(call, team, marker, now, made = []) {
  const items = onePage(await call('list_issues', windowArgs(team, now)), 'issues', 'the run\'s issues');
  const word = new RegExp(`(^|[^a-z0-9-])${marker.replace(/[^a-z0-9-]/g, '')}($|[^a-z0-9-])`);
  return items.filter((i) => (typeof i.title === 'string' && word.test(i.title)) || made.includes(i.id));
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
// not read to its end, or a match that can't be decided)}
async function openMatches(sentryCall, linearCall, {org, project, team, days = 1}) {
  const a = await sentryCall('search_issues', {organizationSlug: org, regionUrl: SENTRY_ISSUES.REGION_URL,
    query: SENTRY_ISSUES.queryOf([project], days), limit: READ_CAP + 1, sort: 'freq', period: SENTRY_ISSUES.periodOf(days)});
  if (a.isError !== false || a.structured == null || !Array.isArray(a.structured.issues)) throw new Error('Sentry\'s search was refused or not read');
  const out = {issues: a.structured.issues.length, open: 0, undecided: 0};
  for (const i of a.structured.issues) {
    const link = SENTRY_ISSUES.linkOf(org, i.shortId);
    const r = await linearCall('list_issues', {team, query: link, includeArchived: true, limit: LIMIT});
    const body = r.isError === false ? bodyWith(r, 'issues') : null;
    const list = body != null && Array.isArray(body.issues) ? {complete: body.hasNextPage === false, items: body.issues} : {complete: false};
    let kind;
    try { kind = matchOf(list, {link, team, lastSeen: i.lastSeen}).kind; } catch { kind = 'unread'; }
    if (kind === 'open') out.open++;
    else if (kind === 'unread' || kind === 'unclear') out.undecided++;
  }
  return out;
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

module.exports = {teamId, windowCreates, marked, listing, unresolved, openMatches, issueState};
