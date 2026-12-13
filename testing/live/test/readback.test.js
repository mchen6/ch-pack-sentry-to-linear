'use strict';
// The driver's reads: Linear with the read-only key (the window's creates, a run's marked issues, the other team's listing) and
// Sentry's pre-check (the part's own query, at most 10 unresolved). Each takes call(tool, args) -> {isError, json}.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../readback');

const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
const NOW = Date.parse('2026-12-26T18:00:00Z');
const page = (key, items, hasNextPage = false) => ({isError: false, json: [{[key]: items, hasNextPage}]});
const fake = (routes) => {
  const calls = [];
  const call = async (tool, args) => { calls.push({tool, args}); return routes(tool, args); };
  return {call, calls};
};

test('the team is the one whose key is exactly the key asked for', async () => {
  const {call} = fake(() => ({isError: false, json: [{id: TEAM, key: 'EXA'}]}));
  assert.strictEqual(await R.teamId(call, 'EXA'), TEAM);
  await assert.rejects(R.teamId(call, 'EX'), /no team with the key EX$/);
});

test('the window\'s creates are read as the part reads them: from 24 h 10 min ago, archived included', async () => {
  const {call, calls} = fake(() => page('issues', [{id: 'X-1'}, {id: 'X-2'}]));
  assert.strictEqual(await R.windowCreates(call, TEAM, NOW), 2);
  assert.deepStrictEqual(calls[0], {tool: 'list_issues', args: {team: TEAM, createdAt: new Date(NOW - (24 * 60 + 10) * 60000).toISOString(), includeArchived: true, limit: 250}});
});

test('a window past one page or refused gives no count', async () => {
  await assert.rejects(R.windowCreates(fake(() => page('issues', [], true)).call, TEAM, NOW), /more than one page/);
  await assert.rejects(R.windowCreates(fake(() => ({isError: true, json: []})).call, TEAM, NOW), /refused/);
});

test('a run\'s issues are the window\'s issues whose title holds its marker', async () => {
  const {call} = fake(() => page('issues', [{id: 'X-1', title: 'TypeError: a mk-r1 b'}, {id: 'X-2', title: 'other mk-r10'}, {id: 'X-3', title: 'x'}]));
  assert.deepStrictEqual((await R.marked(call, TEAM, 'mk-r1', NOW)).map((i) => i.id), ['X-1']);
});

test('an issue the run\'s answer created is the run\'s too, its title without the marker', async () => {
  const {call} = fake(() => page('issues', [{id: 'X-1', title: 'Sentry API-1: a mk-r1'}, {id: 'X-2', title: 'Sentry API-2: # Heading'}, {id: 'X-3', title: 'x'}]));
  assert.deepStrictEqual((await R.marked(call, TEAM, 'mk-r1', NOW, ['X-2', 'X-1'])).map((i) => i.id), ['X-1', 'X-2']);
});

test('the other team\'s listing is each issue\'s id, updatedAt and comment count', async () => {
  const {call} = fake((tool, args) => (tool === 'list_issues' ? page('issues', [{id: 'D-1', updatedAt: 't1'}, {id: 'D-2', updatedAt: 't2'}])
    : page('comments', args.issueId === 'D-1' ? [{id: 'c'}] : [])));
  assert.deepStrictEqual(await R.listing(call, TEAM), [{id: 'D-1', updatedAt: 't1', comments: 1}, {id: 'D-2', updatedAt: 't2', comments: 0}]);
});

test('Sentry\'s pre-check runs the part\'s own query for one project and a day, and counts up to 11', async () => {
  const {call, calls} = fake(() => ({isError: false, json: [], structured: {issues: [{shortId: 'A-1'}, {shortId: 'A-2'}]}}));
  assert.strictEqual(await R.unresolved(call, {org: 'acme-example', project: 'acme-api'}), 2);
  assert.strictEqual(calls[0].tool, 'search_issues');
  assert.deepStrictEqual(Object.keys(calls[0].args).sort(), ['limit', 'organizationSlug', 'period', 'query', 'regionUrl', 'sort']);
  assert.strictEqual(calls[0].args.limit, 11);
  assert.strictEqual(calls[0].args.sort, 'freq');
  assert.match(calls[0].args.query, /acme-api/);
});

test('a seed\'s state is its title, description and statusType as get_issue gives them, and its comments in order', async () => {
  const {call, calls} = fake((tool) => (tool === 'get_issue' ? {isError: false, json: [{id: 'ENG-3', title: 't', description: 'd', statusType: 'started', teamId: TEAM}]}
    : page('comments', [{id: 'c1', body: 'b1'}, {id: 'c2', body: 'b2'}])));
  assert.deepStrictEqual(await R.issueState(call, 'ENG-3'), {title: 't', description: 'd', statusType: 'started', comments: [{body: 'b1'}, {body: 'b2'}]});
  assert.deepStrictEqual(calls.map((c) => c.tool), ['get_issue', 'list_comments']);
  assert.deepStrictEqual(calls[1].args, {issueId: 'ENG-3', limit: 250});
  await assert.rejects(R.issueState(fake(() => ({isError: true, json: []})).call, 'ENG-3'), /ENG-3 was refused or not read/);
  await assert.rejects(R.issueState(fake((tool) => (tool === 'get_issue' ? {isError: false, json: [{id: 'ENG-4', title: 't'}]} : page('comments', []))).call, 'ENG-3'), /ENG-3 was refused or not read/);
});

test('the walk\'s pre-check: per issue of the project\'s day, the pack\'s own match on Linear\'s search by its link, open and undecided counted', async () => {
  const at = '2026-12-26T17:00:00Z';
  const item = (shortId) => ({shortId, title: 't', status: 'unresolved', count: '1', userCount: 1, firstSeen: at, lastSeen: at, project: {slug: 'acme-web'}});
  const sentry = fake(() => ({isError: false, structured: {issues: [item('WEB-1'), item('WEB-2'), item('WEB-3'), item('WEB-4')]}}));
  const holder = (link, over) => ({uuid: 'c1b2c3d4-0000-4000-8000-0123456789ab', id: 'EXA-3', teamId: TEAM, description: `Sentry issue: ${link}`,
    statusType: 'started', archivedAt: null, createdAt: at, ...over});
  const linear = fake((tool, args) => {
    const link = args.query;
    if (link.endsWith('/WEB-1')) return page('issues', [holder(link)]);
    if (link.endsWith('/WEB-2')) return page('issues', [holder(link, {statusType: 'completed', completedAt: at})]);
    if (link.endsWith('/WEB-3')) return page('issues', [holder(link)], true);
    return page('issues', [holder(`${link}0`)]);
  });
  const out = await R.openMatches(sentry.call, linear.call, {org: 'acme-example', project: 'acme-web', team: TEAM});
  assert.deepStrictEqual(out, {issues: 4, open: 1, undecided: 1});
  assert.deepStrictEqual(linear.calls.map((c) => c.args.query), ['WEB-1', 'WEB-2', 'WEB-3', 'WEB-4'].map((s) => `https://acme-example.sentry.io/issues/${s}`));
  assert.ok(linear.calls.every((c) => c.tool === 'list_issues' && c.args.team === TEAM && c.args.includeArchived === true));
  assert.match(sentry.calls[0].args.query, /project:acme-web lastSeen:-1d/);
});
