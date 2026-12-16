'use strict';
// What a planned block's rows will write, told before anything is raised: the pack's own read path decides each planned
// error, against the team's issues as they are and those the rows before it make.
const test = require('node:test');
const assert = require('node:assert');
const {expectRows} = require('../expect');

const ORG = 'acme-example';
const AT = '2026-12-01T10:00:00.000Z';
const link = (id) => `https://${ORG}.sentry.io/issues/${id}`;
const item = (id, over) => ({id, title: 'Tidy the shop window', description: 'Nothing to do with an error.', statusType: 'backlog', createdAt: AT, updatedAt: AT, archivedAt: null, completedAt: null, canceledAt: null, ...over});
// as the fixture app gives them: the frames outermost first, the marker at the message's end
const error = (type, message, file, marker, over = {}) => ({project: 'a', spec: {type, message, marker, level: 'error',
  frames: [{file: 'app/server.js', function: 'handle', line: 12}, {file: 'node_modules/fixture-lib/index.js', function: 'call', line: 5, inApp: false}, {file, function: 'run', line: 4}], ...over}});
const row = (name, runId, entries) => ({row: name, runId, project: 'a', entries});
const actions = (rows) => rows.map((r) => [r.runId, r.creates, r.comments, r.errors.map((e) => (e.linear == null ? e.action : `${e.action} ${e.linear}`))]);

test('an error like nothing in the team is created, one that shares its words and file with an issue is drafted', async () => {
  const items = [item('ENG-6', {title: 'Sentry WEB-3: RangeError: fixture error 1 [mk-smoke]', description: 'app/e1/fail.js:4 in fail1'})];
  const rows = await expectRows({org: ORG, items, rows: [
    row('a row', 'r-1', [error('LockError', 'Lock stock-report is already held', 'src/locks.js', 'mk-r-1')]),
    row('a row', 'r-2', [error('RangeError', 'fixture error 2', 'app/e2/fail.js', 'mk-r-2')])]});
  assert.deepStrictEqual(actions(rows), [['r-1', 1, 0, ['create']], ['r-2', 0, 0, ['draft ENG-6']]]);
});

test('an issue a row makes is there for the rows after it, and one run\'s errors don\'t meet each other', async () => {
  const one = (n, marker) => error('Error', `fixture error ${n}`, 'app/e1/fail.js', marker);
  const rows = await expectRows({org: ORG, items: [], rows: [row('a row', 'r-1', [one(1, 'mk-r-1'), one(2, 'mk-r-1')]), row('a row', 'r-2', [one(3, 'mk-r-2')])]});
  assert.deepStrictEqual(rows.map((r) => [r.creates, r.errors.map((e) => e.action)]), [[2, ['create', 'create']], [0, ['draft']]]);
  assert.match(rows[1].errors[0].linear, /^NEW-[12]$/);
});

test('a known error follows its issue: a comment on an open one, a new issue after a completed one, nothing after a cancelled one', async () => {
  const held = (id, n, over) => item(id, {description: `${'x'.repeat(470)} Sentry issue: ${link(`API-${n}`)}`, ...over});
  const items = [held('ENG-1', 1), held('ENG-2', 2, {statusType: 'completed', completedAt: AT}), held('ENG-3', 3, {statusType: 'canceled', canceledAt: AT})];
  // (the links stand in the visible part here: a pack that reads only the list's text would miss them further down)
  for (const i of items) i.description = i.description.slice(440);
  const known = (n) => ({...error('TypeError', `known ${n}`, `src/k${n}.js`, 'mk-r-1'), shortId: `API-${n}`});
  const [r] = await expectRows({org: ORG, items, rows: [row('a row', 'r-1', [known(1), known(2), known(3)])]});
  assert.deepStrictEqual(actions([r]), [['r-1', 1, 1, ['comment ENG-1', 'createSeenAgain ENG-2', 'listed ENG-3']]]);
});

test('only a row\'s own errors are told, though its run reads the project\'s earlier ones too; another project\'s are not read', async () => {
  const at = (project, e) => ({...e, project});
  const rows = await expectRows({org: ORG, items: [], rows: [row('a row', 'r-1', [error('TypeError', 'alpha beta gamma', 'src/a.js', 'mk-r-1')]),
    {...row('a row', 'r-2', [at('b', error('SyntaxError', 'delta epsilon zeta', 'src/b.js', 'mk-r-2'))]), project: 'b'},
    row('a row', 'r-1', [])]});
  assert.deepStrictEqual(rows.map((r) => [r.runId, r.creates, r.comments, r.errors.length, r.read]), [['r-1', 1, 0, 1, 1], ['r-2', 1, 0, 1, 1], ['r-1', 0, 0, 0, 1]]);
});

test('an error past the ten a run reads is told as not read, never left out', async () => {
  const many = Array.from({length: 12}, (_, n) => error('TypeError', `word${n}alpha word${n}beta`, `src/f${n}.js`, 'mk-r-1'));
  const [r] = await expectRows({org: ORG, items: [], rows: [row('a row', 'r-1', many)]});
  assert.deepStrictEqual([r.read, r.creates, r.errors.length, r.errors.filter((e) => e.action === 'notRead').length], [10, 10, 12, 2]);
});

test('an error two rows raise is one Sentry issue, by its project and fingerprint', async () => {
  const same = (marker, project = 'a') => ({...error('TypeError', 'alpha beta gamma', 'src/a.js', marker, {fingerprint: ['set', '1']}), project});
  const rows = await expectRows({org: ORG, items: [], rows: [row('a row', 'r-1', [same('mk-r-1')]), row('a row', 'r-2', [same('mk-r-2')]), {...row('a row', 'r-3', [same('mk-r-3', 'b')]), project: 'b'}]});
  assert.deepStrictEqual(rows.map((r) => r.read), [1, 1, 1]);
  // (the second run goes by the issue the first one made; a comment on an issue of the same day is held back)
  assert.deepStrictEqual([rows[1].errors[0].linear, rows[1].creates, rows[1].comments], ['NEW-1', 0, 0]);
});
