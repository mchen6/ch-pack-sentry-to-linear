'use strict';
// The write phase: after every read, one write at a time, through ch-access-linear's createIssue and addComment, which
// read again and check for themselves before each write: every new issue first, then the comments, each in the report's
// order (most frequent first). A comment adds to an issue Linear already has, and takes as long as a create even when
// it is refused: before the creates, those on the issues earlier runs made could take a run's whole time, every run.
// The run's answer is built from their answers and the store's records, never from what the scenario meant to do: written
// (Linear's own id and link), failed (by class), mayHaveBeenMade (an outcome not known, this call's or an earlier
// one's), drafted (meant to be written, not tried, and why) and writtenEarlier (earlier calls' writes in about the last day).
// Once a write has been tried, nothing here throws: every write ends in one of those lists.
const {SHORT_ID} = require('./fallback');
const {LINEAR_ID} = require('./possible');

const ADDRESS = {
  createIssue: 'ch-access-linear/linearService.createIssue',
  addComment: 'ch-access-linear/linearService.addComment'
};
// the write each action of the read phase makes
// (draft: a possible match, created only when named, with the possible match it passes over)
const WRITE = {create: 'createIssue', createSeenAgain: 'createIssue', draft: 'createIssue', comment: 'addComment'};
const KIND = {createIssue: 'create', addComment: 'comment'};
const WRITE_OF = {create: 'createIssue', comment: 'addComment'};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Linear's own link in a write's answer (urlOf: null when not in its shape; the write still counts); the store keeps
// it cut after the issue's id (cutUrl), or keeps none
const {urlOf, cutUrl} = require('./linear-link');
const texts = require('./texts');
// a refusal for that write alone; the next issue is still tried
const GOES_ON = new Set(['input', 'late', 'dup', 'notOpen', 'store', 'busy']);
// a limit reached, by which limit: one of the team's or the machine's drafts the later writes of that kind without a
// call; one comment an issue every 23 hours, and no comment on an issue pack 2 created in the last day, refuse
// that issue alone
const CAPS = {createIssue: new Set(['creates', 'teamCreates', 'readBack', 'tooMany']), addComment: new Set(['comments', 'storeYoung', 'oneADay', 'afterCreate'])};
const CAP_ONE_ISSUE = new Set(['oneADay', 'afterCreate']);
// a refusal that ends the phase: the key can't write, Linear's rate limit, or the team in the settings couldn't be read
// or checked
const STOPS = new Set(['scope', 'rate', 'teamUnread']);
// one write action's own refusals for that write alone: Linear's issues couldn't be read for its check, or the Linear
// issue that links to it couldn't be decided; a comment's issue left the team
const GOES_ON_OF = {createIssue: new Set(['unread', 'unclear']), addComment: new Set(['team', 'unread', 'unclear'])};
const isObject = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
// Linear's readable id in a write's answer, or null when it hasn't the id's shape (the write still counts)
const identifierOf = (x) => (typeof x === 'string' && LINEAR_ID.test(x) ? x : null);

// the short id in a store key, `<org>/<shortId>`, or null when the key isn't one of this org's
function shortIdOf(key, org) {
  if (typeof key !== 'string' || !key.startsWith(`${org}/`)) return null;
  const id = key.slice(org.length + 1);
  return SHORT_ID.test(id) ? id : null;
}

// pending's answer, read for this org and team, or null when it can't be read: then nothing is written this run
function earlierOf(answer, {org, team}) {
  const p = isObject(answer) ? answer.output : undefined;
  if (!isObject(p) || !Array.isArray(p.openIntents) || !Array.isArray(p.madeSince)) return null;
  const open = [];
  for (const i of p.openIntents) {
    const shortId = isObject(i) ? shortIdOf(i.key, org) : null;
    if (shortId == null || WRITE_OF[i.kind] == null || i.team !== team) return null;
    open.push({shortId, kind: i.kind});
  }
  const made = [];
  for (const m of p.madeSince) {
    const shortId = isObject(m) ? shortIdOf(m.key, org) : null;
    // a null teamId is a team not known, counted here; a null identifier has no link (the link is cut after it)
    if (shortId == null || WRITE_OF[m.kind] == null || !(m.teamId === team || m.teamId === null) || typeof m.linearId !== 'string'
      || !UUID.test(m.linearId) || !(m.identifier === null || (typeof m.identifier === 'string' && LINEAR_ID.test(m.identifier)))
      || !(m.url === null || cutUrl(m.url, m.identifier) === m.url) || !Number.isFinite(m.at)) return null;
    made.push({shortId, kind: m.kind, linearId: m.linearId, identifier: m.identifier, url: m.url, at: m.at});
  }
  return {open, made};
}
// a write action's answer, classed: {written} with Linear's own values, {failed} with its class, or null when its
// outcome can't be known from it
function outcomeOf(answer, {write, team}) {
  const a = isObject(answer) ? answer.output : undefined;
  if (!isObject(a)) return null;
  if (a.written === true) {
    if (a.kind !== KIND[write] || typeof a.linearId !== 'string' || !UUID.test(a.linearId)
      || a.teamId !== team) return null;
    return {written: {kind: a.kind, linearId: a.linearId, identifier: identifierOf(a.identifier), url: urlOf(a.url), teamId: a.teamId}};
  }
  if (a.written !== false) return null;
  if (GOES_ON.has(a.why) || STOPS.has(a.why)) return {failed: {kind: KIND[write], why: a.why}, stop: STOPS.has(a.why)};
  if (a.why === 'cap' && CAPS[write].has(a.cap)) return {failed: {kind: KIND[write], why: 'cap', cap: a.cap}, stop: false, capped: !CAP_ONE_ISSUE.has(a.cap)};
  if (GOES_ON_OF[write].has(a.why)) return {failed: {kind: KIND[write], why: a.why}, stop: false};
  // a create Linear answered in another team was made: its own id and link, and the phase ends
  if (a.why === 'team' && typeof a.linearId === 'string' && UUID.test(a.linearId)
    && typeof a.teamId === 'string' && a.teamId !== team) {
    return {failed: {kind: 'create', why: 'team', linearId: a.linearId, identifier: identifierOf(a.identifier), url: urlOf(a.url), teamId: a.teamId}, stop: true};
  }
  return null;
}

// writePhase(ctx, read, {notAfter, clock}) -> the report with the five lists. `read` is readPhase's answer: sentry
// (the org and window come from it), report, decisions, team, pending (the earlier calls' records, as pending
// answered) and cleaned (false when the cleaning chain couldn't be reached: then nothing is written).
// file: the short ids the user named to be filed (none when left out): an issue is created only when named. Given, it is
// the run's only writes: a comment on a definite match is written only when named (Matt, 12-17); left out, every
// definite match gets its comment, as before.
async function writePhase(ctx, {sentry, report, decisions, team, pending, cleaned, githubLines}, {notAfter, clock = Date.now, file = []}) {
  const out = {written: [], writtenEarlier: [], failed: [], mayHaveBeenMade: [], drafted: []};
  const named = new Set(Array.isArray(file) ? file : []);
  // (a run given ids writes for them alone, comments included)
  const filing = named.size > 0;
  const {org, window} = sentry;
  const earlier = earlierOf(pending, {org, team});
  if (earlier != null) {
    out.writtenEarlier.push(...earlier.made);
    for (const i of earlier.open) out.mayHaveBeenMade.push({shortId: i.shortId, kind: i.kind, from: 'earlier'});
  }
  const openBefore = new Set(earlier == null ? [] : earlier.open.map((i) => i.shortId));
  const decisionOf = new Map(decisions.map((d) => [d.shortId, d]));
  const actionOf = new Map(decisions.map((d) => [d.shortId, d.action]));
  let stopped = false;
  const capped = new Set();
  // one issue's turn -> [the list its entry goes in, the entry], or null when nothing is said of it here
  const turn = async (issue) => {
    const {shortId} = issue;
    const action = actionOf.get(shortId);
    if (action === 'draft' && !named.has(shortId)) return ['drafted', {shortId, why: 'possibleMatch'}];
    // a closed match Sentry hasn't seen since: nothing is written, and the draft says why
    if (action === 'listed') return ['drafted', {shortId, why: 'closedMatch'}];
    const write = WRITE[action];
    if (write == null || openBefore.has(shortId)) return null;
    if (write === 'addComment' && filing && !named.has(shortId)) return ['drafted', {shortId, why: 'commentNotNamed'}];
    // no create without the user's name for it, whatever else holds
    if (write === 'createIssue' && !named.has(shortId)) return ['drafted', {shortId, why: 'notNamed'}];
    // past the cutoff first: a chain past it fails too, and the time limit is then the reason
    const skip = !(clock() <= notAfter) ? 'late' : cleaned !== true ? 'cleaningUnreachable' : earlier == null ? 'storeUnread' : stopped ? 'stopped'
      : capped.has(write) ? 'capped' : null;
    if (skip != null) return ['drafted', {shortId, why: skip}];
    const {draft, ...entry} = issue;
    let o = null;
    try {
      // (a named possible match goes with the match it passes over: createIssue lets the entry through for that one alone)
      const passedOver = action === 'draft' ? {passedOver: entry.linear.possibleMatch} : {};
      o = outcomeOf(await ctx.call(ADDRESS[write], {org, entry, window, notAfter, ...passedOver}), {write, team});
    } catch {
      o = null;
    }
    if (o == null) {
      stopped = true;
      return ['mayHaveBeenMade', {shortId, kind: KIND[write], from: 'this'}];
    }
    if (o.written != null) return ['written', {shortId, ...o.written}];
    stopped = stopped || o.stop;
    if (o.capped) capped.add(write);
    return ['failed', {shortId, ...o.failed}];
  };
  // the comments' turns after every other's; the lists in the report's order whatever the turns' was
  const commentTurn = (k) => WRITE[actionOf.get(report.issues[k].shortId)] === 'addComment';
  const places = report.issues.map((_, k) => k);
  const said = [];
  for (const k of [...places.filter((n) => !commentTurn(n)), ...places.filter(commentTurn)]) said[k] = await turn(report.issues[k]);
  for (const x of said) if (x != null) out[x[0]].push(x[1]);
  // a named issue this run can't create: not among the issues it listed, listed but not read, or not decided
  const listed = new Set(report.issues.map((i) => i.shortId));
  const unread = new Set(report.coverage.notChecked.map((n) => (isObject(n) ? n.shortId : null)).filter((s) => typeof s === 'string'));
  const notFiled = [...named].filter((s) => !listed.has(s)).map((shortId) => ({shortId,
    why: decisionOf.has(shortId) ? 'undecided' : unread.has(shortId) ? 'notChecked' : 'notInRun'}));
  return {...report, ...withText(out, {report, decisionOf, githubLines, notFiled, more: isObject(sentry) && sentry.more === true})};
}

// Each entry's line (lib/texts.js), and the summary counted from the outcomes.
function withText(out, {report, decisionOf, githubLines, notFiled = [], more = false}) {
  const issueOf = new Map(report.issues.map((i) => [i.shortId, i]));
  const kindOf = (shortId) => KIND[WRITE[(decisionOf.get(shortId) || {}).action]];
  const draftedLine = (d) => {
    const issue = issueOf.get(d.shortId);
    const url = (decisionOf.get(d.shortId) || {}).url;
    if (d.why === 'possibleMatch') return texts.draftedText(d, {possibleMatch: issue.linear.possibleMatch, url});
    if (d.why === 'closedMatch') return texts.draftedText(d, {match: issue.linear.match.id, url});
    // (an open match: its link is the decision's match's own)
    if (d.why === 'commentNotNamed') return texts.draftedText(d, {match: issue.linear.match.id, url: ((decisionOf.get(d.shortId) || {}).match || {}).url});
    return texts.draftedText(d, {kind: kindOf(d.shortId)});
  };
  const outcome = new Map();
  for (const [list, o] of [[out.drafted, 'drafted'], [out.failed, 'failed'], [out.mayHaveBeenMade, 'may'], [out.written, 'written']]) {
    for (const e of list) outcome.set(e.shortId, o);
  }
  const CATEGORY = {comment: 'open', create: 'none', createSeenAgain: 'closed', listed: 'closed', draft: 'possible'};
  const rows = report.issues.map((i) => ({category: CATEGORY[(decisionOf.get(i.shortId) || {}).action], outcome: outcome.get(i.shortId) || 'drafted'}));
  return {
    summary: texts.summaryText(rows, report.coverage.notChecked.length, texts.githubRunLines(report.issues, githubLines),
      {...report.coverage, notNamed: out.drafted.filter((d) => d.why === 'notNamed' || d.why === 'possibleMatch').length, notFiled: notFiled.length, more, commentsNotNamed: out.drafted.filter((d) => d.why === 'commentNotNamed').length}),
    written: out.written,
    writtenEarlier: out.writtenEarlier.map((w) => ({...w, text: texts.earlierText(w)})),
    failed: out.failed.map((f) => ({...f, text: texts.failedText(f)})),
    mayHaveBeenMade: out.mayHaveBeenMade.map((m) => ({...m, text: texts.mayText(m)})),
    drafted: out.drafted.map((d) => ({...d, text: draftedLine(d)})),
    notFiled: notFiled.map((n) => ({...n, text: texts.notFiledText(n)})),
    more
  };
}

module.exports = {ADDRESS, writePhase};
