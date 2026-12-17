'use strict';
// The live deps: the runner's reads over the driver's own clients, the send log's line, the wait for Sentry. Each
// client is a fake call(tool, args); nothing here reaches a network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../live');
const tmpDir = require('./tmp-dirs').tmpDirs();

const NOW = Date.parse('2026-12-26T18:05:00Z');
const page = (key, items) => ({isError: false, json: [{[key]: items, hasNextPage: false}]});
const fake = (routes) => {
  const calls = [];
  return {calls, call: async (tool, args) => { calls.push({tool, args}); return routes(tool, args); }};
};

test('a send-log line is the table\'s row, in the config\'s time zone, appended to the file', () => {
  const file = path.join(tmpDir('ch-p2-live-log-'), 'sends.md');
  L.appendLine(file, {target: 'sentry', count: 1, runId: 'e1-1226', whatFor: 'E1 raise', total: 5}, {session: 'C', timeZone: 'America/Los_Angeles', now: NOW});
  L.appendLine(file, {target: 'count', count: 0, runId: 'e1-1226', whatFor: 'after E1', total: 6}, {session: 'C', timeZone: 'America/Los_Angeles', now: NOW});
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '| 12-26 | 10:05 | C | sentry | 1 | e1-1226 | E1 raise | 5 |\n| 12-26 | 10:05 | C | count | 0 | e1-1226 | after E1 | 6 |\n');
});

test('the workspace\'s total is every listed team\'s issues, archived included', async () => {
  const {call, calls} = fake((tool, args) => (tool === 'list_teams' ? page('teams', [{id: 't1'}, {id: 't2'}]) : page('issues', args.team === 't1' ? [{}, {}] : [{}])));
  assert.deepStrictEqual(await L.workspaceTotal(call), {issues: 3});
  assert.deepStrictEqual(calls.slice(1).map((c) => c.args), [{team: 't1', includeArchived: true, limit: 250}, {team: 't2', includeArchived: true, limit: 250}]);
});

test('the wait ends once Sentry lists the raised issues as seen since the raise, and gives up after its time', async () => {
  let polls = 0;
  const seen = async () => (++polls >= 3 ? 2 : 1);
  const slept = [];
  await L.waitFor({seen, want: 2, sleep: async (ms) => { slept.push(ms); }, tries: 5, every: 20000});
  assert.deepStrictEqual(slept, [20000, 20000]);
  await assert.rejects(L.waitFor({seen: async () => 0, want: 1, sleep: async () => {}, tries: 3, every: 1}), /Sentry listed 0 of the 1 raised issues/);
});

// Sentry gives an issue's last event in whole seconds; the raise's time has milliseconds
test('the issues counted after a raise are last seen in its second or later and carry the run\'s marker, from the project\'s own query', async () => {
  const marker = 'ch-e2e-e1-1226';
  const of = (title, lastSeen) => ({title, lastSeen});
  const rows = [
    ['in the raise\'s own second', of(`Error: boom [${marker}]`, '2026-12-26T18:00:00Z'), 1],
    ['later', of(`Error: boom [${marker}]`, '2026-12-26T18:00:03Z'), 1],
    ['in the second before', of(`Error: boom [${marker}]`, '2026-12-26T17:59:59Z'), 0],
    ['in the same second, without the marker', of('Error: boom', '2026-12-26T18:00:00Z'), 0],
    ['later, with another run\'s marker', of(`Error: boom [${marker}0]`, '2026-12-26T18:00:03Z'), 0],
    ['later, its title cut, so the marker can\'t be told', of('Error: a long one ch-e2...', '2026-12-26T18:00:03Z'), 1],
    ['later, the first line of a raised message with a line break', of('Error: first line', '2026-12-26T18:00:03Z'), 1],
    ['the same, a message event', of('first line', '2026-12-26T18:00:03Z'), 1],
    ['later, that line inside another title', of('Error: not the first line', '2026-12-26T18:00:03Z'), 0],
    ['before, the first line of a raised message with a line break', of('Error: first line', '2026-12-26T17:59:59Z'), 0],
    ['no time', of(`Error: boom [${marker}]`, 'x'), 0],
    ['no title', of(undefined, '2026-12-26T18:00:03Z'), 0]
  ];
  for (const [what, issue, want] of rows) {
    const {call, calls} = fake(() => ({isError: false, json: [], structured: {issues: [issue]}}));
    assert.strictEqual(await L.seenSince(call, {org: 'acme-example', project: 'web', since: '2026-12-26T18:00:00.812Z', marker, lines: ['first line']}), want, what);
    assert.strictEqual(calls[0].tool, 'search_issues');
    assert.strictEqual(calls[0].args.query, 'is:unresolved project:web lastSeen:-1d');
  }
});

test('of the raised messages, only one with a line break gives a first line its title is told by', () => {
  const of = (message) => ({spec: {message}});
  assert.deepStrictEqual(L.firstLines([of('one line'), of('# Heading\n> quote'), of('first line\r\nsecond'), of('a \rb'), {spec: {}}]), ['# Heading', 'first line', 'a']);
});

test('a raised title can lose the marker when its message has a line break, or when it is longer than the report shows', () => {
  const of = (message, type) => [{spec: {message, ...(type != null ? {type} : {})}}];
  assert.strictEqual(L.losesMarker(of('fixture e1 error 1', 'RangeError'), 'mk-e1-1226'), false);
  assert.strictEqual(L.losesMarker(of('one\ntwo', 'Error'), 'mk'), true);
  // ("Error: " and " [mk]" are 12 characters)
  assert.deepStrictEqual([68, 69].map((n) => L.losesMarker(of('x'.repeat(n), 'Error'), 'mk')), [false, true]);
  assert.deepStrictEqual([75, 76].map((n) => L.losesMarker(of('x'.repeat(n)), 'mk')), [false, true]);
  assert.strictEqual(L.losesMarker([...of('short'), ...of('one\ntwo')], 'mk'), true);
});

test('a search hit counts only an issue that holds the raw value', async () => {
  const {call} = fake((tool, args) => page('issues', args.query === 'v1' ? [{title: 'a v1 b', description: ''}, {title: 'v12', description: 'near'}] : [{title: 'x', description: 'y'}]));
  assert.strictEqual(await L.searchHits(call, 'team', ['v1', 'v2']), 2);
});

test('the other issue\'s holders are the team\'s issues holding its link, with their comments', async () => {
  const link = 'https://acme-example.sentry.io/issues/API-2';
  const {call, calls} = fake((tool) => (tool === 'list_issues' ? page('issues', [{id: 'EXA-1', description: `x ${link}`}, {id: 'EXA-2', description: `${link}0`}])
    : page('comments', [{body: 'a'}])));
  assert.deepStrictEqual(await L.other(call, 'team', link), {holders: ['EXA-1'], comments: 1});
  // (in quotation marks: only the issues that hold it, below a list's cut too)
  assert.strictEqual(calls[0].args.query, `"${link}"`);
});

test('a raw value, and the other issue\'s link, are found where the list cuts the text off', async () => {
  const link = 'https://acme-example.sentry.io/issues/API-2';
  const whole = {id: 'EXA-1', title: 't', updatedAt: 't1', description: `${'x'.repeat(460)} v1 ${link}`};
  const {call, calls} = fake((tool) => (tool === 'list_issues' ? page('issues', [{...whole, description: `${whole.description.slice(0, 449)}\u2026 (truncated, use \`get_issue\` for full description)`}])
    : tool === 'get_issue' ? {isError: false, json: [whole]} : page('comments', [])));
  assert.strictEqual(await L.searchHits(call, 'team', ['v1', 'v2']), 1);
  // (one read for both values)
  assert.strictEqual(calls.filter((c) => c.tool === 'get_issue').length, 1);
  assert.deepStrictEqual(await L.other(call, 'team', link), {holders: ['EXA-1'], comments: 0});
});

test('E11\'s refused calls log a line before the write and answer each tool\'s result', async () => {
  const order = [];
  const {call} = fake((tool) => { order.push(tool); return {isError: true, json: [], structured: null}; });
  const out = await L.refusedCalls(call, 'EXB-1', {log: () => order.push('log'), runId: 'e11-1226', total: 7});
  assert.deepStrictEqual(order, ['get_issue', 'list_comments', 'log', 'save_comment']);
  assert.deepStrictEqual(Object.keys(out), ['get_issue', 'list_comments', 'save_comment']);
});

test('E9\'s Sentry text is what the project\'s search for the run\'s marker answers, whole', async () => {
  const {call, calls} = fake(() => ({isError: false, json: [], structured: {issues: [{title: 'a v1 mk-r1'}]}}));
  assert.strictEqual(await L.markedText(call, {org: 'acme-example', project: 'web', marker: 'mk-r1'}), JSON.stringify({issues: [{title: 'a v1 mk-r1'}]}));
  assert.strictEqual(calls[0].args.query, 'is:unresolved project:web lastSeen:-1d mk-r1');
  await assert.rejects(L.markedText(fake(() => ({isError: true, json: [], structured: null})).call, {org: 'o', project: 'web', marker: 'm'}), /refused or not read/);
});

test('the local send log\'s lines not yet in the committed log are counted; no local log is none', () => {
  const dir = tmpDir('ch-p2-live-unlogged-');
  const local = path.join(dir, 'local.md');
  const committed = path.join(dir, 'committed.md');
  fs.writeFileSync(committed, '# log\n| a |\n| b |\n');
  assert.strictEqual(L.unlogged(local, committed), 0);
  fs.writeFileSync(local, '| a |\n| b |\n');
  assert.strictEqual(L.unlogged(local, committed), 0);
  fs.appendFileSync(local, '| c |\n\n');
  assert.strictEqual(L.unlogged(local, committed), 1);
  assert.throws(() => L.unlogged(local, path.join(dir, 'none.md')), /the committed send log can't be read/);
});

test('the walk\'s raised ids: Sentry\'s search for the run\'s marker over the project\'s day, last seen in the raise\'s second or later', async () => {
  const marker = 'ch-e2e-walk-1231';
  const {call, calls} = fake(() => ({isError: false, json: [], structured: {issues: [
    {shortId: 'WEB-1', title: `Error: boom [${marker}]`, lastSeen: '2026-12-26T18:00:00Z'},
    {shortId: 'WEB-2', title: 'Error: a long one, cut...', lastSeen: '2026-12-26T18:00:03Z'},
    {shortId: 'WEB-0', title: `Error: boom [${marker}]`, lastSeen: '2026-12-26T17:59:59Z'}]}}));
  assert.deepStrictEqual(await L.markedIdsSince(call, {org: 'acme-example', project: 'web', since: '2026-12-26T18:00:00.812Z', marker}), ['WEB-1', 'WEB-2']);
  // (the marker is in the query: an issue whose events don't hold it, a cut title or not, is never among them)
  assert.strictEqual(calls[0].args.query, `is:unresolved project:web lastSeen:-1d ${marker}`);
});
