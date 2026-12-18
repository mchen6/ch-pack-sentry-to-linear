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

// Linear: a list gives at most 500 characters of a description, the last 51 of them its own note; get_issue gives it whole
const NOTE = '\u2026 (truncated, use `get_issue` for full description)';
const cutText = (d) => (d.length > 500 ? `${d.slice(0, 449)}${NOTE}` : d);
const LONG = `${'x'.repeat(460)} Sentry issue: https://acme-example.sentry.io/issues/API-1`;
const linearOf = (items) => fake((tool, args) => (tool === 'list_issues' ? page('issues', items.map((i) => ({...i, description: cutText(i.description)})))
  : tool === 'get_issue' ? {isError: false, json: items.filter((i) => i.id === args.id)} : page('comments', [])));
const reads = (calls) => calls.filter((c) => c.tool === 'get_issue').map((c) => c.args.id);

test('a run\'s issues hold their whole text, read one by one, where the list cuts it', async () => {
  const {call, calls} = linearOf([{id: 'X-1', title: 'a mk-r1', description: LONG, teamId: TEAM}, {id: 'X-2', title: 'b mk-r1', description: 'short', teamId: TEAM}, {id: 'X-3', title: 'x', description: LONG}]);
  const out = await R.marked(call, TEAM, 'mk-r1', NOW);
  assert.deepStrictEqual(out.map((i) => [i.id, i.description, i.teamId]), [['X-1', LONG, TEAM], ['X-2', 'short', TEAM]]);
  assert.deepStrictEqual(reads(calls), ['X-1', 'X-2']);
});

test('a run\'s issue whose whole text is refused, is another issue\'s, or is cut itself gives no answer', async () => {
  const list = page('issues', [{id: 'X-1', title: 'a mk-r1', description: cutText(LONG)}]);
  for (const answer of [{isError: true, json: []}, {isError: false, json: [{id: 'X-2', description: LONG}]}, {isError: false, json: [{id: 'X-1'}]},
    {isError: false, json: [{id: 'X-1', description: cutText(LONG)}]}]) {
    await assert.rejects(R.marked(fake((tool) => (tool === 'list_issues' ? list : answer)).call, TEAM, 'mk-r1', NOW), /X-1's whole text was refused or not read/);
  }
});

test('a text is cut by Linear\'s note or by its 500 characters, so a changed note is noticed too', () => {
  assert.deepStrictEqual([cutText(LONG), 'y'.repeat(500), `short${NOTE}`, 'y'.repeat(499), '', undefined, null].map(R.isCut), [true, true, true, false, false, false, false]);
  assert.strictEqual(cutText(LONG).length, 500);
});

test('whole texts: only a cut one is read, and once while the issue is unchanged', async () => {
  const items = [{id: 'X-1', updatedAt: 't1', description: LONG}, {id: 'X-2', updatedAt: 't1', description: 'short'}];
  const {call, calls} = linearOf(items);
  const whole = R.wholeTexts(call);
  const listed = items.map((i) => ({...i, description: cutText(i.description)}));
  // (marked as read whole: the pack's match takes any other text this long as cut)
  const want = [{...items[0], fullText: true}, items[1]];
  assert.deepStrictEqual(await whole(listed), want);
  assert.deepStrictEqual(await whole(listed), want);
  assert.deepStrictEqual(reads(calls), ['X-1']);
  await whole([{...listed[0], updatedAt: 't2'}]);
  assert.deepStrictEqual(reads(calls), ['X-1', 'X-1']);
});

test('a run\'s issues are the window\'s issues whose title holds its marker', async () => {
  const {call} = linearOf([{id: 'X-1', title: 'TypeError: a mk-r1 b', description: ''}, {id: 'X-2', title: 'other mk-r10', description: ''}, {id: 'X-3', title: 'x', description: ''}]);
  assert.deepStrictEqual((await R.marked(call, TEAM, 'mk-r1', NOW)).map((i) => i.id), ['X-1']);
});

test('an issue the run\'s answer created is the run\'s too, its title without the marker', async () => {
  const {call} = linearOf([{id: 'X-1', title: 'Sentry API-1: a mk-r1', description: ''}, {id: 'X-2', title: 'Sentry API-2: # Heading', description: ''}, {id: 'X-3', title: 'x', description: ''}]);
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
    const link = args.query.slice(1, -1);
    if (link.endsWith('/WEB-1')) return page('issues', [holder(link)]);
    if (link.endsWith('/WEB-2')) return page('issues', [holder(link, {statusType: 'completed', completedAt: at})]);
    if (link.endsWith('/WEB-3')) return page('issues', [holder(link)], true);
    return page('issues', [holder(`${link}0`)]);
  });
  const out = await R.openMatches(sentry.call, linear.call, {org: 'acme-example', project: 'acme-web', team: TEAM});
  assert.deepStrictEqual(out, {issues: 4, open: 1, undecided: 1});
  assert.deepStrictEqual(linear.calls.map((c) => c.args.query), ['WEB-1', 'WEB-2', 'WEB-3', 'WEB-4'].map((s) => `"https://acme-example.sentry.io/issues/${s}"`));
  assert.ok(linear.calls.every((c) => c.tool === 'list_issues' && c.args.team === TEAM && c.args.includeArchived === true));
  assert.match(sentry.calls[0].args.query, /project:acme-web lastSeen:-1d/);
});

test('the open holders of the project\'s day: by the same match, each open one\'s short id and Linear issue; closed, cut-off and unmatched ones left out', async () => {
  const at = '2026-12-26T17:00:00Z';
  const item = (shortId) => ({shortId, title: 't', status: 'unresolved', count: '1', userCount: 1, firstSeen: at, lastSeen: at, project: {slug: 'acme-web'}});
  const sentry = fake(() => ({isError: false, structured: {issues: [item('WEB-1'), item('WEB-2'), item('WEB-3'), item('WEB-4')]}}));
  const holder = (link, over) => ({uuid: 'c1b2c3d4-0000-4000-8000-0123456789ab', id: 'EXA-3', teamId: TEAM, description: `Sentry issue: ${link}`,
    statusType: 'started', archivedAt: null, createdAt: at, ...over});
  const linear = fake((tool, args) => {
    const link = args.query.slice(1, -1);
    if (link.endsWith('/WEB-1')) return page('issues', [holder(link)]);
    if (link.endsWith('/WEB-2')) return page('issues', [holder(link, {id: 'EXA-4', statusType: 'completed', completedAt: at})]);
    if (link.endsWith('/WEB-3')) return page('issues', [holder(link, {id: 'EXA-5'})], true);
    return page('issues', [holder(`${link}0`)]);
  });
  assert.deepStrictEqual(await R.openHolders(sentry.call, linear.call, {org: 'acme-example', project: 'acme-web', team: TEAM}), [{shortId: 'WEB-1', id: 'EXA-3', uuid: 'c1b2c3d4-0000-4000-8000-0123456789ab'}]);
  assert.deepStrictEqual(await R.openMatches(sentry.call, linear.call, {org: 'acme-example', project: 'acme-web', team: TEAM}), {issues: 4, open: 1, undecided: 1});
});

test('a Linear issue\'s marked comments for one Sentry issue: those of its one page whose first line is the pack\'s marker and whose link is that issue\'s; a person\'s, and another issue\'s, left out; a refused list is an error', async () => {
  const mk = (id, tail) => ({id, body: `Added by countinghouse from Sentry; events through 2026-12-26\nSentry issue: https://acme-example.sentry.io/issues/${tail}`});
  const {call, calls} = fake(() => page('comments', [mk('c1', 'WEB-7'), {id: 'c2', body: 'a person\'s note on https://acme-example.sentry.io/issues/WEB-7'},
    {id: 'c3', body: 'quoting it: Added by countinghouse from Sentry'}, mk('c4', 'WEB-1'), mk('c5', 'WEB-70'), mk('c6', 'WEB-7')]));
  assert.strictEqual(await R.markedComments(call, 'EXA-3', 'WEB-7'), 2);
  assert.deepStrictEqual(calls.map((c) => [c.tool, c.args]), [['list_comments', {issueId: 'EXA-3', limit: 250}]]);
  await assert.rejects(R.markedComments(fake(() => ({isError: true, json: []})).call, 'EXA-3', 'WEB-7'), /EXA-3/);
  // (a project slug with an underscore: its short id is matched whole, as the link holds it; a longer one is another issue)
  const u = fake(() => page('comments', [mk('c1', 'MY_APP-7'), mk('c2', 'MY_APP-7_X'), mk('c3', 'MYAPP-7'), mk('c4', 'MY.APP-7'), mk('c5', 'MY_APP-7')]));
  assert.strictEqual(await R.markedComments(u.call, 'EXA-3', 'MY_APP-7'), 2);
});

test('the open holders are taken from the issues a run reads, the 10 most frequent: the search\'s 11th isn\'t matched', async () => {
  const at = '2026-12-26T17:00:00Z';
  const item = (shortId) => ({shortId, title: 't', status: 'unresolved', count: '1', userCount: 1, firstSeen: at, lastSeen: at, project: {slug: 'acme-web'}});
  const ids = Array.from({length: 11}, (_, k) => `WEB-${k + 1}`);
  const sentry = fake(() => ({isError: false, structured: {issues: ids.map(item)}}));
  const linear = fake(() => page('issues', []));
  assert.deepStrictEqual(await R.openHolders(sentry.call, linear.call, {org: 'acme-example', project: 'acme-web', team: TEAM}), []);
  assert.strictEqual(linear.calls.length, 10);
  assert.ok(!linear.calls.some((c) => c.args.query.endsWith('/WEB-11"')));
  // (the walk's pre-check still counts the 11th)
  const s2 = fake(() => ({isError: false, structured: {issues: ids.map(item)}}));
  assert.strictEqual((await R.openMatches(s2.call, fake(() => page('issues', [])).call, {org: 'acme-example', project: 'acme-web', team: TEAM})).issues, 11);
});

test('the walk\'s pre-check finds a link the list cuts off, and an issue whose whole text can\'t be read is undecided', async () => {
  const at = '2026-12-26T17:00:00Z';
  const item = (shortId) => ({shortId, title: 't', status: 'unresolved', count: '1', userCount: 1, firstSeen: at, lastSeen: at, project: {slug: 'acme-web'}});
  const sentry = fake(() => ({isError: false, structured: {issues: [item('WEB-1'), item('WEB-2')]}}));
  const long = (id) => `${'x'.repeat(460)} Sentry issue: https://acme-example.sentry.io/issues/${id}`;
  const holder = (n, id) => ({uuid: `c1b2c3d4-0000-4000-8000-0123456789a${n}`, id: `EXA-${n}`, teamId: TEAM, description: long(id), statusType: 'started', archivedAt: null, createdAt: at, updatedAt: at});
  const of = {'WEB-1': holder(1, 'WEB-1'), 'WEB-2': holder(2, 'WEB-2')};
  const linear = fake((tool, args) => {
    if (tool === 'list_issues') { const i = of[args.query.slice(1, -1).split('/').pop()]; return page('issues', [{...i, description: cutText(i.description)}]); }
    return args.id === 'EXA-1' ? {isError: false, json: [of['WEB-1']]} : {isError: true, json: []};
  });
  assert.deepStrictEqual(await R.openMatches(sentry.call, linear.call, {org: 'acme-example', project: 'acme-web', team: TEAM}), {issues: 2, open: 1, undecided: 1});
});
