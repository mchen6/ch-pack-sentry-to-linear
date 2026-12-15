'use strict';
// The Linear side of the read path, on the stand-in with every part's own handler: the team first, a search by each
// issue's exact link, the chain, then a fallback search for an issue with no definite match, by its short id and one
// word of the CHAINED title only; and what assemble is told for each issue.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const {makeStandIn} = require('../testing/stand-in');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');

const ORG = 'acme-example';
const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
const OTHER_TEAM = 'f1b2c3d4-0000-4000-8000-0123456789ab';
const T0 = Date.parse('2026-12-01T12:00:00Z');
const NOT_AFTER = T0 + 37000;
const ASSEMBLE = 'ch-step-issue-report/issueReportService.assemble';
const PARTS = ['ch-step-redact/redactService.redact', 'ch-step-log-clean/cleanService.clean'];
const sentryResult = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
// Linear's answers in the shapes the probes recorded
const L = require('../testing/linear-answers');
const linearResult = L.text;
const linkOf = (shortId) => `https://${ORG}.sentry.io/issues/${shortId}`;
const sentryItem = (n, over = {}) => ({shortId: `ACME-API-${n}`, title: `Fixture error ${n}`, culprit: 'app.handler', firstSeen: '2026-11-30T10:00:00Z',
  lastSeen: '2026-12-01T10:00:00Z', occurrences: 10 - n, usersImpacted: 1, projectSlug: 'acme-api', status: 'unresolved', assignedTo: null, ...over});
let uuidN = 0;
const uuid = () => `c0000000-0000-4000-8000-${String(++uuidN).padStart(12, '0')}`;
// a Linear item as list_issues gives it (the fields match.js and the fallback read)
const linearItem = (over = {}) => L.listItem({uuid: uuid(), id: 'ENG-41', teamId: TEAM, title: 'Something else', description: '', statusType: 'started',
  createdAt: '2026-11-20T10:00:00Z', completedAt: null, canceledAt: null, archivedAt: null, ...over});

// routes: {link: {<shortId>: [items] | answer}, fallback: (query) => [items] | answer}; frames: {<shortId>: [Sentry's frames]}
function standIn(items, routes = {}, {team = {}, frames = {}} = {}) {
  const sentry = (tool, args) => {
    if (tool === 'find_organizations') return sentryResult({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null});
    if (tool === 'search_issues') return sentryResult({issues: items});
    const stack = frames[args.issueId];
    return sentryResult({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}],
      exceptions: stack ? [{type: 'Error', value: 'x', stacktrace: {frames: stack}}] : []}});
  };
  const page = (x) => (Array.isArray(x) ? L.listIssuesAnswer(x) : x);
  const linear = (tool, args) => {
    if (tool === 'get_team') return team instanceof Error || (team && team.isError) ? team : L.getTeamAnswer(team);
    if (tool === 'list_issues') {
      const m = /^https:\/\/[^/]+\/issues\/(.+)$/.exec(args.query);
      if (m != null) return page((routes.link || {})[m[1]] || []);
      return page(routes.fallback ? routes.fallback(args.query) : []);
    }
    return new Error(`no route for ${tool}`);
  };
  return makeStandIn({sentry, linear, clock: () => T0,
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
}
const readPhase = (...a) => require('../lib/read').readPhase(...a);
const input = {projects: ['acme-api'], days: 14, notAfter: NOT_AFTER};
const searches = (s) => s.calls.filter((c) => c.remote === 'linear' && c.tool === 'list_issues');
const sentToAssemble = (s) => {
  const a = s.calls.filter((c) => c.remote === ASSEMBLE);
  assert.strictEqual(a.length, 1, 'assemble ran once');
  return a[0].args.issues;
};
const linearOf = (s, shortId) => sentToAssemble(s).find((i) => i.shortId === shortId).linear;
// the reason for an issue whose Linear match couldn't be decided
const UNDECIDED = 'whether it matches a Linear issue couldn\'t be decided';
// the issue is left out of assemble's issues and listed in its coverage.notChecked with that reason
function assertUndecided(s, shortId) {
  assert.ok(!sentToAssemble(s).some((i) => i.shortId === shortId), `${shortId} is not sent as an issue`);
  const listed = s.calls.find((c) => c.remote === ASSEMBLE).args.coverage.notChecked.filter((n) => n.shortId === shortId);
  assert.deepStrictEqual(listed, [{shortId, what: UNDECIDED}]);
}

test.before(() => { sentryClock.now = () => T0; });
test.after(() => { sentryClock.now = () => Date.now(); });

test('the order: the team, then each issue\'s link search, then the chain, then the fallback searches, then assemble', async () => {
  const s = standIn([sentryItem(1), sentryItem(2)], {link: {'ACME-API-1': [linearItem({description: `See ${linkOf('ACME-API-1')}`})]}});
  await readPhase(s.ctx, input, {clock: () => T0});
  const linear = s.calls.filter((c) => c.remote === 'linear');
  assert.strictEqual(linear[0].tool, 'get_team');
  const linkSearches = searches(s).filter((c) => c.args.query.startsWith('https://'));
  assert.deepStrictEqual(linkSearches.map((c) => c.args), [{team: TEAM, query: linkOf('ACME-API-1'), includeArchived: true, limit: 250},
    {team: TEAM, query: linkOf('ACME-API-2'), includeArchived: true, limit: 250}].map((a) => linkSearches[0].args.includeArchived === undefined ? {team: a.team, query: a.query} : a));
  const lastPart = Math.max(...s.calls.filter((c) => PARTS.includes(c.remote)).map((c) => c.n));
  const fallbacks = searches(s).filter((c) => !c.args.query.startsWith('https://'));
  assert.strictEqual(fallbacks.length, 1, 'one fallback search, for the issue with no definite match');
  assert.ok(Math.min(...linkSearches.map((c) => c.n)) < Math.min(...s.calls.filter((c) => PARTS.includes(c.remote)).map((c) => c.n)), 'the link searches come before the chain');
  assert.ok(fallbacks[0].n > lastPart, 'the fallback search comes after the chain');
  assert.ok(s.calls.find((c) => c.remote === ASSEMBLE).n > fallbacks[0].n, 'assemble comes last');
});

test('a definite match: open is a match to comment on, completed or canceled a closed one; none is null', async () => {
  const s = standIn([sentryItem(1), sentryItem(2), sentryItem(3)], {link: {
    'ACME-API-1': [linearItem({id: 'ENG-41', description: linkOf('ACME-API-1')})],
    'ACME-API-2': [linearItem({id: 'ENG-42', description: linkOf('ACME-API-2'), statusType: 'canceled', canceledAt: '2026-11-25T10:00:00Z'})]}});
  const r = await readPhase(s.ctx, input, {clock: () => T0});
  assert.deepStrictEqual(linearOf(s, 'ACME-API-1'), {match: {id: 'ENG-41', open: true}, possibleMatch: null});
  assert.deepStrictEqual(linearOf(s, 'ACME-API-2'), {match: {id: 'ENG-42', open: false}, possibleMatch: null});
  assert.deepStrictEqual(linearOf(s, 'ACME-API-3'), {match: null, possibleMatch: null});
  assert.deepStrictEqual(r.decisions.map((d) => [d.shortId, d.action]), [['ACME-API-1', 'comment'], ['ACME-API-2', 'listed'], ['ACME-API-3', 'create']]);
});

test('an issue of another team holding the link is no match', async () => {
  const s = standIn([sentryItem(1)], {link: {'ACME-API-1': [linearItem({teamId: OTHER_TEAM, description: linkOf('ACME-API-1')})]}});
  await readPhase(s.ctx, input, {clock: () => T0});
  assert.deepStrictEqual(linearOf(s, 'ACME-API-1'), {match: null, possibleMatch: null});
});

test('a link search not read to its end, or a match it can\'t decide: the issue is not checked, and said why', async () => {
  const twins = [linearItem({id: 'ENG-1', description: linkOf('ACME-API-2')}), linearItem({id: 'ENG-2', description: linkOf('ACME-API-2')})];
  const s = standIn([sentryItem(1), sentryItem(2)], {link: {'ACME-API-1': linearResult({issues: [], hasNextPage: true}), 'ACME-API-2': twins}});
  const r = await readPhase(s.ctx, input, {clock: () => T0});
  for (const id of ['ACME-API-1', 'ACME-API-2']) assertUndecided(s, id);
  assert.deepStrictEqual(r.decisions.map((d) => d.action), ['notChecked', 'notChecked']);
  assert.strictEqual(searches(s).length, 2, 'no fallback search for them');
});

test('a fallback search finds a possible match by the short id, and the issue is drafted', async () => {
  const s = standIn([sentryItem(1, {title: 'TimeoutError: upstream request exceeded deadline'})],
    {fallback: () => [linearItem({id: 'ENG-77', title: 'Checkout times out (ACME-API-1)'})]});
  const r = await readPhase(s.ctx, input, {clock: () => T0});
  assert.deepStrictEqual(linearOf(s, 'ACME-API-1'), {match: null, possibleMatch: 'ENG-77'});
  assert.strictEqual(r.decisions[0].action, 'draft');
});

test('a fallback search finds a possible match by the file of a frame Sentry gave with an app scheme, and the issue is drafted', async () => {
  const s = standIn([sentryItem(1, {title: 'QueryError: connection pool exhausted while saving order'})],
    {fallback: () => [linearItem({id: 'ENG-77', title: 'Connection pool exhausted while saving order', description: 'Seen in db.js'})]},
    {frames: {'ACME-API-1': [{filename: 'app:///lib/db.js', function: 'q', lineNo: 7, inApp: true}]}});
  const r = await readPhase(s.ctx, input, {clock: () => T0});
  assert.deepStrictEqual(linearOf(s, 'ACME-API-1'), {match: null, possibleMatch: 'ENG-77'});
  assert.strictEqual(r.decisions[0].action, 'draft');
});

test('a fallback query holds only the short id and the longest word of the chained title', async () => {
  const v = 'Q' + crypto.randomBytes(8).toString('hex') + 'z';
  const word = 'Zz' + 'abcdefghijklmnopqrstuvwxyz'.slice(0, 20);
  const s = standIn([sentryItem(1, {title: `Error password=${v}Longerthananywordinthetitle and token=${v} ${word}`})]);
  await readPhase(s.ctx, input, {clock: () => T0});
  const fallbacks = searches(s).filter((c) => !c.args.query.startsWith('https://'));
  for (const c of searches(s)) assert.ok(!c.args.query.includes(v.slice(-12)) && !c.args.query.includes(v.slice(0, 12)), 'no part of the secret reaches a query');
  assert.strictEqual(fallbacks.length, 1);
  const title = sentToAssemble(s)[0].title;
  const [id, w] = fallbacks[0].args.query.split(' ');
  assert.strictEqual(id, 'ACME-API-1');
  assert.ok(title.includes(w), 'the word is in the chained title');
  assert.ok(/^[A-Za-z]{4,32}$/.test(w));
});

test('no word to search by, a withheld title included: no fallback search, and the issue is not checked', async () => {
  const s = standIn([sentryItem(1, {title: 'a 1 b2 [x]'}), sentryItem(2, {title: `-----BEGIN ${'RSA PRIVATE'} KEY-----\nMIIB`})]);
  const r = await readPhase(s.ctx, input, {clock: () => T0});
  assert.strictEqual(searches(s).filter((c) => !c.args.query.startsWith('https://')).length, 0);
  assert.deepStrictEqual(r.decisions.map((d) => d.action), ['notChecked', 'notChecked']);
  for (const id of ['ACME-API-1', 'ACME-API-2']) assertUndecided(s, id);
});

test('a fallback search not read to its end, or past the cutoff: the issue is not checked', async () => {
  const unread = standIn([sentryItem(1)], {fallback: () => linearResult({issues: [], hasNextPage: true})});
  assert.strictEqual((await readPhase(unread.ctx, input, {clock: () => T0})).decisions[0].action, 'notChecked');
  assertUndecided(unread, 'ACME-API-1');
  const late = standIn([sentryItem(1)]);
  let now = T0;
  // the clock passes the cutoff once the chain has run
  const r = await readPhase(late.ctx, input, {clock: () => now, chainForTests: async (f) => { now = NOT_AFTER + 1; return {texts: f, withheld: 0, failed: false}; }});
  assert.strictEqual(searches(late).filter((c) => !c.args.query.startsWith('https://')).length, 0);
  assert.strictEqual(r.decisions[0].action, 'notChecked');
  assertUndecided(late, 'ACME-API-1');
});

test('Linear answering without the team refuses the run before any search, as the module\'s error with the not-returned text; nothing is assembled', async () => {
  const {TEAM_NOT_RETURNED} = require('../lib/read');
  for (const team of [{key: 'OTHER'}, {id: undefined}, {id: 'not-a-uuid'}, {isError: true, content: [{type: 'text', text: 'no'}]}]) {
    const s = standIn([sentryItem(1)], {}, {team});
    await assert.rejects(readPhase(s.ctx, input, {clock: () => T0}), (e) => e.code === 'LINEAR_TEAM_NOT_RETURNED' && e.message === `LINEAR_TEAM_NOT_RETURNED: ${TEAM_NOT_RETURNED}` && e.kind === 'module', JSON.stringify(team));
    assert.strictEqual(searches(s).length, 0);
    assert.strictEqual(s.calls.filter((c) => c.remote === ASSEMBLE).length, 0);
  }
});

test('Linear not answering the team lookup refuses the run as the module\'s error, with the unreached text, never the not-returned one', async () => {
  const {LINEAR_UNREACHED} = require('../lib/read');
  const s = standIn([sentryItem(1)], {}, {team: new Error('transport')});
  await assert.rejects(readPhase(s.ctx, input, {clock: () => T0}), (e) => e.code === 'LINEAR_UNREACHED' && e.message === `LINEAR_UNREACHED: ${LINEAR_UNREACHED}` && e.kind === 'module');
  assert.strictEqual(searches(s).length, 0);
  assert.strictEqual(s.calls.filter((c) => c.remote === ASSEMBLE).length, 0);
});
