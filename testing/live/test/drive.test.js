'use strict';
// The block runner: a block's gates, then each row's pre-checks, the send log's line before every send, the raise, the
// wait for Sentry, the reads before and after the run, the row's check and the record. Every read and send is a fake.
const test = require('node:test');
const assert = require('node:assert');
const {runBlock} = require('../drive');

const HOUR = 3600000;
const NOW = Date.parse('2026-12-26T18:00:00Z');
const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
const empty = (over = {}) => ({issues: [], written: [], writtenEarlier: [], failed: [], mayHaveBeenMade: [], drafted: [], ...over});
const created = (shortId, identifier) => ({kind: 'create', shortId, identifier, linearId: `u-${identifier}`, teamId: TEAM, url: `https://linear.app/acme-example/issue/${identifier}`});

// a world the fakes share: the window's creates, the workspace's issues, Linear's marked issues
function world(over = {}) {
  const events = [];
  const w = {window: 0, workspace: 4, unresolved: 2, store: 25 * HOUR, record: {v: 1, sets: {}, creates: []}, marked: [], seed: {title: 't', description: 'd', statusType: 'backlog', comments: []}, answers: [], ...over};
  const deps = {
    now: () => NOW,
    team: TEAM,
    markerOf: (row) => `mk-${row.runId}`,
    storeAge: () => w.store,
    record: {load: () => w.record, save: (r) => { events.push('save'); w.record = r; }},
    reads: {
      windowCreates: async () => w.window,
      workspace: async () => ({issues: w.workspace}),
      unresolved: async () => w.unresolved,
      marked: async () => w.marked,
      issueState: async () => w.seed,
      // (a row given file: the day's open holders, none by default, and a Linear issue's comment count)
      openHolders: async () => [],
      markedComments: async () => 0,
      // (Sentry's ids for the row's marker since its raise: as many as it raised, by default)
      raisedIds: async (row) => Array.from({length: row.newIssues}, (_, i) => `WEB-${i + 1}`),
    },
    raise: async (row) => { events.push(`raise ${row.row}`); return {sent: row.newIssues, at: new Date(NOW).toISOString()}; },
    waitIngest: async (row) => { events.push(`wait ${row.row}`); },
    run: async (row) => {
      events.push(`run ${row.row}`);
      const a = w.answers.shift();
      for (const x of (a.written || []).filter((y) => y.kind === 'create')) { w.window += 1; w.workspace += 1; w.marked = [...w.marked, {id: x.identifier, teamId: TEAM, title: `Sentry ${x.shortId}: e mk-${row.runId}`, description: 'x', statusType: 'backlog'}]; }
      return a;
    },
    log: (line) => events.push(`log ${line.target} ${line.count} ${line.whatFor} ${line.total}`),
    // (no wait: each sleep is recorded)
    sleep: async (ms) => { w.slept = [...(w.slept || []), ms]; },
  };
  return {w, deps, events};
}

const E1 = {row: 'E1', runId: 'e1-1226', project: 'web', raise: {set: 'e1', project: 'b'}, newIssues: 1, creates: 1, comments: 0};

test('a row runs in order: pre-checks, a log line, the raise, the wait, a log line, the run, the check, the record', async () => {
  const {w, deps, events} = world({answers: [empty({issues: [{shortId: 'WEB-1', link: 'l', linear: {match: null, possibleMatch: null}}], written: [created('WEB-1', 'EXA-9')]})]});
  const out = await runBlock({id: 'b1', expectedInWindow: 0, rows: [E1]}, deps);
  assert.deepStrictEqual(events, ['log sentry 1 E1 raise 4', 'raise E1', 'wait E1', 'log linear 1 E1 run 5', 'run E1', 'save', 'log count 0 after E1 5']);
  assert.strictEqual(out.refused, undefined);
  assert.strictEqual(out.rows.length, 1);
  assert.strictEqual(out.rows[0].row, 'E1');
  assert.deepStrictEqual(out.rows[0].counts, {written: 1, writtenEarlier: 0, failed: 0, drafted: 0, mayHaveBeenMade: 0});
  assert.deepStrictEqual(w.record.creates, [{run: 'e1-1226', at: new Date(NOW).toISOString()}]);
});

test('the run\'s issues are read after it with the ones its answer created only when a raised title can lose the marker', async () => {
  for (const [lost, want] of [[true, ['EXA-9']], [false, []]]) {
    const {deps} = world({answers: [empty({issues: [{shortId: 'WEB-1', link: 'l', linear: {match: null, possibleMatch: null}}], written: [created('WEB-1', 'EXA-9')]})]});
    const asked = [];
    const {marked} = deps.reads;
    deps.reads.marked = async (...a) => { asked.push(a); return marked(); };
    deps.raise = async () => ({sent: 1, at: new Date(NOW).toISOString(), lines: [], lost});
    await runBlock({id: 'b1', expectedInWindow: 0, rows: [E1]}, deps);
    assert.deepStrictEqual(asked, [['mk-e1-1226', []], ['mk-e1-1226', want]]);
  }
});

test('a row\'s failures come back as its check gives them', async () => {
  const {deps} = world({answers: [empty()]});
  const out = await runBlock({id: 'b1', expectedInWindow: 0, rows: [E1]}, deps);
  assert.strictEqual(out.rows[0].pass, false);
  assert.ok(out.rows[0].failures.length > 0);
});

test('a dry run reads and checks every gate and sends nothing', async () => {
  const {deps, events} = world();
  const out = await runBlock({id: 'b1', expectedInWindow: 0, rows: [E1]}, {...deps, dry: true});
  assert.deepStrictEqual(events, []);
  assert.deepStrictEqual(out.planned, [{target: 'sentry', count: 1, runId: 'e1-1226', whatFor: 'E1 raise'}, {target: 'linear', count: 1, runId: 'e1-1226', whatFor: 'E1 run'}]);
});

for (const [name, over, block, why] of [
  ['the store under 24 h old', {store: 23 * HOUR}, {}, /under 24 h/],
  ['a block within 24 h 10 min of the last create', {record: {v: 1, sets: {}, creates: [{run: 'x', at: new Date(NOW - HOUR).toISOString()}]}}, {}, /24 h 10 min/],
  ['a window other than the plan\'s', {window: 3}, {}, /the plan expects 0/],
  ['a workspace past 200 with the block\'s creates', {workspace: 200}, {}, /201 issues/],
  ['a window past 20 with the row\'s creates', {window: 20}, {expectedInWindow: 20}, /21 creates/],
  ['a project past the read cap with the new issues', {unresolved: 10}, {}, /11 unresolved/],
]) {
  test(`${name} refuses the block before any send`, async () => {
    const {deps, events} = world(over);
    const out = await runBlock({id: 'b1', expectedInWindow: 0, rows: [E1], ...block}, deps);
    assert.match(out.refused, why);
    assert.deepStrictEqual(events, []);
  });
}

test('a warm-up of W0 rows that plan no create starts within 24 h 10 min of the last create; one with any other row doesn\'t, nor any other block', async () => {
  const over = {store: null, seed: {id: 'EXA-3', comments: []}, record: {v: 1, sets: {}, creates: [{run: 'x', at: new Date(NOW - HOUR).toISOString()}]}};
  const W0 = {row: 'W0', runId: 'w0-1222', project: 'web', raise: null, events: 0, newIssues: 0, creates: 0, comments: 0, seeds: {seed: 'EXA-3'}};
  const of = async (block, w = over) => (await runBlock({id: 'w', ...block}, {...world(w).deps, dry: true})).refused;
  assert.strictEqual(await of({warmUp: true, rows: [W0]}), undefined);
  assert.match(await of({warmUp: true, rows: [W0, {...W0, creates: 1}]}), /24 h 10 min/);
  assert.match(await of({warmUp: true, rows: [(({creates, ...rest}) => rest)(W0)]}), /24 h 10 min/);
  for (const row of ['E1', 'E7']) assert.match(await of({warmUp: true, rows: [W0, {...W0, row}]}), /24 h 10 min/, row);
  assert.match(await of({warmUp: true, rows: []}), /24 h 10 min/);
  assert.match(await of({rows: [W0]}, {...over, store: 48 * HOUR}), /24 h 10 min/);
  const w = world(over);
  w.deps.reads.openMatches = async () => ({issues: 0, open: 0, undecided: 0});
  assert.match((await runBlock({id: 'w', walk: true, rows: [W0]}, {...w.deps, dry: true})).refused, /24 h 10 min/);
});

test('the warm-up block needs a store with no first time, and runs its row on the seed', async () => {
  const W0 = {row: 'W0', runId: 'w0-1222', project: 'web', raise: {set: 'labelled', only: [4]}, events: 1, newIssues: 0, creates: 0, comments: 0, seeds: {seed: 'EXA-3'}};
  const answer = empty({issues: [{shortId: 'WEB-4', linear: {match: {id: 'EXA-3', open: true}, possibleMatch: null}}], failed: [{kind: 'comment', why: 'cap', cap: 'storeYoung', shortId: 'WEB-4', text: 't'}]});
  const young = world({store: HOUR});
  assert.match((await runBlock({id: 'w', warmUp: true, rows: [W0]}, young.deps)).refused, /no first time/);
  const {deps, events} = world({store: null, answers: [answer]});
  const out = await runBlock({id: 'w', warmUp: true, rows: [W0]}, deps);
  assert.strictEqual(out.refused, undefined);
  assert.deepStrictEqual(out.rows[0].failures, []);
  assert.ok(events.includes('log linear 0 W0 run 4'));
});

test('E6 runs the row before it again at once, with no raise, and checks against the first answer', async () => {
  const E2 = {row: 'E2', runId: 'e2-1226', project: 'web', raise: {set: 'labelled', only: [2]}, events: 1, newIssues: 0, creates: 0, comments: 1, seeds: {seed: 'EXA-4'}};
  const E6 = {row: 'E6', again: true, runId: 'e2-1226', project: 'web', newIssues: 0, creates: 0, comments: 0, seeds: {seed: 'EXA-4'}};
  const first = empty({written: [{kind: 'comment', shortId: 'WEB-2', identifier: 'EXA-4', linearId: 'u', teamId: TEAM, url: null}]});
  const second = empty({writtenEarlier: [{kind: 'comment', shortId: 'WEB-2', identifier: 'EXA-4', linearId: 'u', url: null, at: 1, text: 't'}]});
  const {deps, events} = world({answers: [first, second]});
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E2, E6]}, deps);
  assert.deepStrictEqual(events.filter((e) => /^(raise|run|wait)/.test(e)), ['raise E2', 'wait E2', 'run E2', 'run E6']);
  assert.deepStrictEqual(out.rows[1].failures, []);
});

test('an error after a send stops the block and says which row', async () => {
  const {deps} = world();
  deps.run = async () => { throw new Error('the runtime did not answer'); };
  const out = await runBlock({id: 'b1', expectedInWindow: 0, rows: [E1, {...E1, runId: 'e1b'}]}, deps);
  assert.match(out.stopped, /E1: the runtime did not answer/);
  assert.strictEqual(out.rows.length, 0);
});

test('the run\'s creates are recorded at once, before the reads after it, the ones it may have made and Linear put in another team included', async () => {
  const a = empty({written: [created('WEB-1', 'EXA-9')], mayHaveBeenMade: [{shortId: 'WEB-2', kind: 'create', from: 'this'}, {shortId: 'WEB-3', kind: 'comment', from: 'this'}],
    failed: [{kind: 'create', why: 'team', linearId: 'u', shortId: 'WEB-4', text: 't'}]});
  const {w, deps} = world({answers: [a]});
  deps.reads.marked = async () => { if (deps.ran) throw new Error('the run\'s issues: the list was refused or not read'); return []; };
  const run = deps.run;
  deps.run = async (row) => { const x = await run(row); deps.ran = true; return x; };
  const out = await runBlock({id: 'b1', expectedInWindow: 0, rows: [{...E1, creates: 3}]}, deps);
  assert.match(out.stopped, /E1: the run's issues/);
  assert.strictEqual(w.record.creates.length, 3);
});

test('a row that raises names its events; one with none refuses the block before any send', async () => {
  const {deps, events} = world();
  const out = await runBlock({id: 'b1', expectedInWindow: 0, rows: [{...E1, newIssues: 0}]}, deps);
  assert.match(out.refused, /E1: the row raises but names no event/);
  assert.deepStrictEqual(events, []);
});

test('a row with no raise sends nothing to Sentry and waits for nothing', async () => {
  const {deps, events} = world({answers: [empty()]});
  await runBlock({id: 'b1', expectedInWindow: 0, rows: [{...E1, raise: null, newIssues: 0, creates: 0}]}, deps);
  assert.deepStrictEqual(events.filter((e) => /sentry|raise|wait/.test(e)), []);
});

test('a workspace count refused before a send stops the block with no send', async () => {
  const {deps, events} = world();
  let n = 0;
  deps.reads.workspace = async () => (++n === 1 ? {issues: 4} : {refused: 'a team\'s list was refused or not read'});
  const out = await runBlock({id: 'b1', expectedInWindow: 0, rows: [E1]}, deps);
  assert.match(out.stopped, /E1: the workspace's issues couldn't be counted/);
  assert.deepStrictEqual(events, []);
});

test('E7 is sized when it starts: 21 - k errors raised and 20 - k creates, k being the window\'s count then', async () => {
  const E7 = {row: 'E7', runId: 'e7-1229', project: 'b', raise: {set: 'e7', project: 'b'}};
  const dry = world({window: 17});
  const planned = await runBlock({id: 'b', expectedInWindow: 17, rows: [E7]}, {...dry.deps, dry: true});
  assert.deepStrictEqual(planned.planned, [{target: 'sentry', count: 4, runId: 'e7-1229', whatFor: 'E7 raise'}, {target: 'linear', count: 3, runId: 'e7-1229', whatFor: 'E7 run'}]);
  const {deps, events} = world({window: 17, answers: [empty()]});
  const raised = [];
  const raise = deps.raise;
  deps.raise = async (row) => { raised.push(row.raise); return raise(row); };
  await runBlock({id: 'b', expectedInWindow: 17, rows: [E7]}, deps);
  assert.deepStrictEqual(raised, [{set: 'e7', project: 'b', count: 4}]);
  assert.ok(events.includes('log linear 3 E7 run 7'));
  const full = world({window: 20});
  assert.match((await runBlock({id: 'b', expectedInWindow: 20, rows: [E7]}, full.deps)).stopped, /E7: not run: the window holds 20 creates/);
});

test('a walk block runs in a fresh home only', async () => {
  const warm = world();
  const K0r = {row: 'K0', runId: 'walk-1231', project: 'b', raise: {set: 'walk'}, look: true, newIssues: 1, creates: 0, comments: 0};
  assert.match((await runBlock({id: 'w', walk: true, rows: [K0r]}, warm.deps)).refused, /the walk runs only in a fresh home/);
});

test('a walk block is refused while the project\'s day holds any issue: one with an open Linear match or an undecided one named as such, else their number', async () => {
  const K1 = {row: 'K1', runId: 'walk-1231', project: 'b', raise: {set: 'walk'}, newIssues: 1, creates: 1, comments: 0};
  for (const [m, re] of [[{issues: 3, open: 1, undecided: 0}, /^1 issue of the walk's project in the window has an open Linear issue holding its link$/],
    [{issues: 3, open: 2, undecided: 0}, /^2 issues of the walk's project in the window have an open Linear issue holding their link$/],
    [{issues: 3, open: 0, undecided: 1}, /^Linear's match for 1 issue of the walk's project in the window couldn't be decided$/],
    [{issues: 2, open: 0, undecided: 0}, /^Sentry already lists 2 errors from the last 24 hours in the walk's project$/],
    [{issues: 1, open: 0, undecided: 0}, /^Sentry already lists 1 error from the last 24 hours in the walk's project$/],
    [{issues: 11, open: 0, undecided: 0}, /^Sentry already lists more than 10 errors from the last 24 hours in the walk's project$/]]) {
    const {deps, events} = world({store: null});
    deps.reads.openMatches = async (project) => { assert.strictEqual(project, 'b'); return m; };
    assert.match((await runBlock({id: 'w', walk: true, rows: [K1]}, deps)).refused, re);
    assert.ok(!events.some((e) => String(e).startsWith('raise')));
  }
});

test('K0 is refused before its raise when its raised entries hold no secret line that redact masks', async () => {
  const K1 = {row: 'K0', runId: 'walk-1231', project: 'b', raise: {set: 'e9', only: [5, 12], project: 'b'}, look: true, newIssues: 2, creates: 0, comments: 0};
  const {deps, events} = world({store: null});
  deps.reads.openMatches = async () => ({issues: 0, open: 0, undecided: 0});
  deps.secrets = () => ({refused: 'entry 12 of the walk\'s set holds no secret line that redact masks'});
  const out = await runBlock({id: 'w', walk: true, rows: [K1]}, deps);
  assert.match(JSON.stringify(out), /entry 12 of the walk's set holds no secret line that redact masks/);
  assert.ok(!events.some((e) => String(e).startsWith('raise')));
});

test('each row\'s answer and its run\'s issues as Linear shows them go to the deps\' seen, when given, after its check', async () => {
  const first = empty({written: [created('WEB-1', 'EXA-9')]});
  const {deps} = world({answers: [first]});
  const seen = [];
  deps.seen = (row, answer, issues) => seen.push([row, answer.written.length, issues.map((i) => typeof i.description)]);
  const out = await runBlock({id: 'b', rows: [E1]}, deps);
  assert.deepStrictEqual(out.rows.map((r) => r.row), ['E1']);
  assert.deepStrictEqual(seen, [['E1', 1, ['string']]]);
});

// The walk under (d'): K0 raises and looks, K1 files exactly the raised errors, K2 runs again with no file
const raise = {set: 'e9', only: [5, 12], project: 'b'};
const K0 = {row: 'K0', runId: 'walk-1231', project: 'b', raise, look: true, newIssues: 2, creates: 0, comments: 0};
const K1 = {row: 'K1', again: true, runId: 'walk-1231', project: 'b', raise, fileFrom: 'K0', afterPass: true, newIssues: 2, creates: 2, comments: 0};
const K2 = {row: 'K2', again: true, runId: 'walk-1231', project: 'b', newIssues: 0, creates: 0, comments: 0};
const look = (ids) => ({summary: 's', issues: ids.map((shortId) => ({shortId, title: `x [mk-walk-1231]`, filed: {answer: 'no'}})), couldntTell: [], coverage: {issuesListed: ids.length, notChecked: []}});
function walkWorld(lookIds, raisedIds = ['WEB-1', 'WEB-2']) {
  const secret = ['fake', 'walk', 'secret', '3'].join('-');
  const first = empty({written: [created('WEB-1', 'EXA-9'), created('WEB-2', 'EXA-10')]});
  const earlier = (s, id) => ({kind: 'create', shortId: s, identifier: id, linearId: 'u', url: `https://linear.app/acme-example/issue/${id}`, at: 1, text: 't'});
  const second = empty({writtenEarlier: [earlier('WEB-1', 'EXA-9'), earlier('WEB-2', 'EXA-10')], drafted: [{shortId: 'WEB-1', why: 'notNamed', text: 't'}, {shortId: 'WEB-2', why: 'notNamed', text: 't'}]});
  const w = world({store: null, answers: [look(lookIds), first, second]});
  const {deps} = w;
  deps.secrets = () => ({secrets: [secret]});
  deps.reads.openMatches = async () => ({issues: 0, open: 0, undecided: 0});
  deps.reads.raisedIds = async () => raisedIds;
  deps.reads.sentryText = async () => JSON.stringify({t: secret});
  deps.reads.searchHits = async () => 0;
  const filed = [];
  const run = deps.run;
  deps.run = async (row) => {
    if (!row.look) filed.push(row.file);
    const a = await run(row);
    if (row.row === 'K1') deps.reads.marked = async () => [{id: 'EXA-9', title: 'Sentry WEB-1: x', description: '> x <secret>'}, {id: 'EXA-10', title: 'Sentry WEB-2: x', description: '> y <secret>'}];
    return a;
  };
  return {...w, filed};
}

test('the walk: K0 raises and looks, K1 files exactly the two raised errors, K2 runs again with no file', async () => {
  const {deps, filed, events} = walkWorld(['WEB-1', 'WEB-2']);
  const out = await runBlock({id: 'w', walk: true, rows: [K0, K1, K2]}, deps);
  assert.strictEqual(out.refused, undefined);
  assert.strictEqual(out.stopped, undefined);
  assert.deepStrictEqual(out.rows.map((r) => [r.row, r.failures]), [['K0', []], ['K1', []], ['K2', []]]);
  assert.deepStrictEqual(filed, [['WEB-1', 'WEB-2'], undefined], 'K1 names the two raised, K2 none');
  assert.deepStrictEqual(events.filter((e) => e.startsWith('raise')), ['raise K0'], 'only K0 raises');
});

test('K1, given file: a create it tried for an id not named fails, whether refused or not known to have finished', async () => {
  for (const [k, x] of [['failed', {kind: 'create', shortId: 'WEB-9', why: 'scope'}], ['mayHaveBeenMade', {kind: 'create', shortId: 'WEB-9', from: 'this'}]]) {
    const {deps, w} = walkWorld(['WEB-1', 'WEB-2']);
    w.answers[1][k].push(x);
    const out = await runBlock({id: 'w', walk: true, rows: [K0, K1, K2]}, deps);
    const k1 = out.rows.find((r) => r.row === 'K1');
    assert.ok(k1.failures.includes('the run tried a create for WEB-9, which it wasn\'t given in file'), `${k}: ${JSON.stringify(k1.failures)}`);
  }
});

test('a look listing a third not-filed issue: K0 fails and the walk ends with no filing call', async () => {
  const {deps, filed} = walkWorld(['WEB-1', 'WEB-2', 'WEB-3']);
  const out = await runBlock({id: 'w', walk: true, rows: [K0, K1, K2]}, deps);
  assert.deepStrictEqual(out.rows.map((r) => r.row), ['K0']);
  assert.strictEqual(out.rows[0].pass, false);
  assert.match(out.stopped, /^K1: not run: K0 failed$/);
  assert.deepStrictEqual(filed, []);
});

test('a K0 that fails for any reason (a raised error said filed): the walk ends with no filing call', async () => {
  const {deps, filed, w} = walkWorld(['WEB-1', 'WEB-2']);
  w.answers[0].issues[1].filed = {answer: 'yes', linear: {id: 'EXA-1', open: true}};
  const out = await runBlock({id: 'w', walk: true, rows: [K0, K1, K2]}, deps);
  assert.match(out.stopped, /^K1: not run: K0 failed$/);
  assert.deepStrictEqual(filed, []);
});

test('K1\'s file is the look\'s not-filed ids that Sentry lists as raised, and only exactly the raised number of them', () => {
  const {fileOf} = require('../drive');
  const a = look(['WEB-1', 'WEB-2', 'WEB-3']);
  assert.deepStrictEqual(fileOf(look(['WEB-2', 'WEB-1']), ['WEB-1', 'WEB-2'], 2), {file: ['WEB-2', 'WEB-1']});
  // (a third not filed is never named; the two raised are)
  assert.deepStrictEqual(fileOf(a, ['WEB-1', 'WEB-2'], 2), {file: ['WEB-1', 'WEB-2']});
  assert.match(fileOf(a, ['WEB-1'], 2).why, /Sentry lists 1 of the 2 errors raised/);
  assert.match(fileOf(look(['WEB-1']), ['WEB-1', 'WEB-2'], 2).why, /the look lists 1 of the 2 errors raised as not filed/);
  const filedOne = look(['WEB-1', 'WEB-2']);
  filedOne.issues[0].filed = {answer: 'possibly', linear: {id: 'EXA-1'}, by: 'words'};
  assert.match(fileOf(filedOne, ['WEB-1', 'WEB-2'], 2).why, /the look lists 1 of the 2 errors raised as not filed/);
  assert.match(fileOf(null, ['WEB-1', 'WEB-2'], 2).why, /no look/);
});

test('K0\'s raise that can lose the marker carries to K1: its run\'s issues are read with the ones it created', async () => {
  const {deps} = walkWorld(['WEB-1', 'WEB-2']);
  const raiseFn = deps.raise;
  deps.raise = async (row) => ({...(await raiseFn(row)), lost: true});
  const asked = [];
  const marked = deps.reads.marked;
  deps.reads.marked = async (marker, made) => { asked.push(made); return marked(marker, made); };
  const run = deps.run;
  deps.run = async (row) => { const a = await run(row); const m = deps.reads.marked; deps.reads.marked = async (marker, made) => { asked.push(made); return m(marker, made); }; return a; };
  await runBlock({id: 'w', walk: true, rows: [K0, K1, K2]}, deps);
  assert.ok(asked.some((m) => Array.isArray(m) && m.includes('EXA-9') && m.includes('EXA-10')), JSON.stringify(asked));
});

test('the walk is refused before its raise when K1\'s creates would pass the team\'s window: K0 gates them', async () => {
  const {deps, events, filed, w} = walkWorld(['WEB-1', 'WEB-2']);
  w.window = 19;
  const out = await runBlock({id: 'w', walk: true, rows: [{...K0, gateCreates: 2}, K1, K2]}, deps);
  assert.match(out.refused, /K0: the window would hold 21 creates/);
  assert.ok(!events.some((e) => String(e).startsWith('raise')));
  assert.deepStrictEqual(filed, []);
});

// (d'): a row that plans creates names its own raised errors in file, read by the run's marker after its raise
function fileWorld(byRun, answers, over = {}) {
  const w = world({answers, ...over});
  const filed = [];
  w.deps.reads.raisedIds = async (row) => byRun[row.runId] || [];
  const run = w.deps.run;
  w.deps.run = async (row) => { filed.push([row.row, row.file]); return run(row); };
  return {...w, filed};
}
const made1 = (s, id) => empty({issues: [{shortId: s, link: 'l', linear: {match: null, possibleMatch: null}}], written: [created(s, id)]});

test('a create row names exactly its own raised errors in file; a row with no create names none', async () => {
  const E2 = {row: 'E2', runId: 'e2-1226', project: 'b', raise: {set: 'labelled', only: [2]}, events: 1, newIssues: 0, creates: 0, comments: 1, seeds: {seed: 'EXA-2'}};
  const f = fileWorld({'e1-1226': ['WEB-1'], 'e2-1226': ['WEB-7']}, [made1('WEB-1', 'EXA-9'), empty()]);
  await runBlock({id: 'b', expectedInWindow: 0, rows: [E1, E2]}, f.deps);
  assert.deepStrictEqual(f.filed, [['E1', ['WEB-1']], ['E2', undefined]]);
});

test('two create rows raising in the same project: neither names the other\'s ids, and an id named before stops the row', async () => {
  const E1b = {...E1, runId: 'e1-1227'};
  const f = fileWorld({'e1-1226': ['WEB-1'], 'e1-1227': ['WEB-2']}, [made1('WEB-1', 'EXA-9'), made1('WEB-2', 'EXA-10')]);
  await runBlock({id: 'b', expectedInWindow: 0, rows: [E1, E1b]}, f.deps);
  assert.deepStrictEqual(f.filed, [['E1', ['WEB-1']], ['E1', ['WEB-2']]]);
  const g = fileWorld({'e1-1226': ['WEB-1'], 'e1-1227': ['WEB-1']}, [made1('WEB-1', 'EXA-9'), empty()]);
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1, E1b]}, g.deps);
  assert.strictEqual(out.stopped, 'E1: not run: WEB-1 was named by E1 before');
  assert.deepStrictEqual(g.filed, [['E1', ['WEB-1']]]);
});

test('a create row whose search lists other than its raised count stops before its run, with no filing call', async () => {
  for (const ids of [[], ['WEB-1', 'WEB-9']]) {
    const f = fileWorld({'e1-1226': ids}, [made1('WEB-1', 'EXA-9')]);
    const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
    const line = `Sentry lists ${ids.length} of the 1 errors raised`;
    assert.strictEqual(out.stopped, `E1: not run: ${line}`);
    assert.deepStrictEqual(f.filed, []);
    // (after its raise too, the row is in the rows as not run, never a pass)
    assert.deepStrictEqual(out.rows, [{row: 'E1', pass: false, notRun: true, failures: [line]}]);
  }
});

test('a create row that created an issue it wasn\'t given in file fails', async () => {
  const two = empty({issues: [], written: [created('WEB-1', 'EXA-9'), created('WEB-5', 'EXA-11')]});
  const f = fileWorld({'e1-1226': ['WEB-1']}, [two]);
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(out.rows[0].failures.includes('the run created WEB-5, which it wasn\'t given in file'), JSON.stringify(out.rows[0].failures));
});

test('E8, the read-only key, names its raised errors so that the write is tried and refused', async () => {
  const E8 = {row: 'E8', runId: 'e8-1226', project: 'b', key: 'read', raise: {set: 'e8', project: 'b'}, newIssues: 2, creates: 0, comments: 0};
  const f = fileWorld({'e8-1226': ['WEB-3', 'WEB-4']}, [empty()]);
  await runBlock({id: 'b', expectedInWindow: 0, rows: [E8]}, f.deps);
  assert.deepStrictEqual(f.filed, [['E8', ['WEB-3', 'WEB-4']]]);
});

test('a create row that would name more than the filing tool takes is not run, before its raise', async () => {
  const big = {...E1, newIssues: 11, creates: 11};
  const f = fileWorld({}, []);
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [big]}, f.deps);
  assert.strictEqual(out.stopped, 'E1: not run: it would name 11 errors; the filing tool takes at most 10');
  assert.ok(!f.events.some((e) => e.startsWith('raise')));
});

test('E7 below 11 in the window is not run, before its raise: shown as not run, never a pass, and the block not all green', async () => {
  const E7 = {row: 'E7', runId: 'e7-1229', project: 'b', raise: {set: 'e7', project: 'b'}};
  const f = fileWorld({'e1-1226': ['WEB-1']}, [made1('WEB-1', 'EXA-9')], {window: 9});
  const out = await runBlock({id: 'b', expectedInWindow: 9, rows: [E1, E7]}, f.deps);
  const line = 'the window holds 10 creates; E7 needs at least 11, so that its 11 errors fit one run\'s 10';
  assert.strictEqual(out.stopped, `E7: not run: ${line}`);
  assert.deepStrictEqual(out.rows.at(-1), {row: 'E7', pass: false, notRun: true, failures: [line]});
  assert.ok(!f.events.includes('raise E7'));
  assert.ok(out.rows.some((r) => !r.pass));
  // (the dry plan says the same)
  const dry = fileWorld({}, [], {window: 10});
  assert.strictEqual((await runBlock({id: 'b', expectedInWindow: 10, rows: [E7]}, {...dry.deps, dry: true})).stopped, 'E7: not run: the window holds 10 creates; E7 needs at least 11, so that its 11 errors fit one run\'s 10');
});

test('E7 at 11 or more names all its 21 - k raised errors, at least the cap\'s size, so its last create meets the cap', async () => {
  const E7 = {row: 'E7', runId: 'e7-1229', project: 'b', raise: {set: 'e7', project: 'b'}};
  const ids = Array.from({length: 8}, (_, i) => `WEB-${i + 1}`);
  const f = fileWorld({'e7-1229': ids}, [empty()], {window: 13});
  await runBlock({id: 'b', expectedInWindow: 13, rows: [E7]}, f.deps);
  assert.deepStrictEqual(f.filed, [['E7', ids]]);
  assert.ok(f.filed[0][1].length === 20 - 13 + 1);
});

test('a create row\'s check counts only its own run\'s creates: an earlier run\'s open intent is not one it made unnamed', async () => {
  const a = made1('WEB-1', 'EXA-9');
  a.mayHaveBeenMade = [{shortId: 'WEB-5', kind: 'create', from: 'earlier'}];
  const f = fileWorld({'e1-1226': ['WEB-1']}, [a]);
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(!out.rows[0].failures.some((l) => l.includes('WEB-5')), JSON.stringify(out.rows[0].failures));
});

// (Matt's (c), 12-17: a run given file writes only for the ids named there, comments included; an open match not
// named is drafted commentNotNamed, with no call)
const openOn = (s, on) => ({shortId: s, link: 'l', linear: {match: {id: on, open: true}, possibleMatch: null}});
const commentOn = (shortId, identifier) => ({kind: 'comment', shortId, identifier, linearId: `u-${identifier}`, teamId: TEAM, url: `https://linear.app/acme-example/issue/${identifier}`});
// (the lines of the file input's checks; E1's own check isn't what these rows test)
const fileLine = (l) => /given in file|commentNotNamed/.test(l);
const withOpen = (over) => {
  const a = made1('WEB-1', 'EXA-9');
  a.issues.push(openOn('WEB-7', 'EXA-2'));
  return Object.assign(a, over);
};

test('a row given file fails when its run wrote a comment for an id it wasn\'t given', async () => {
  const a = withOpen({});
  a.written.push(commentOn('WEB-7', 'EXA-2'));
  const f = fileWorld({'e1-1226': ['WEB-1']}, [a]);
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(out.rows[0].failures.includes('the run wrote a comment for WEB-7, which it wasn\'t given in file'), JSON.stringify(out.rows[0].failures));
});

test('a row given file fails when its run tried a comment for an id it wasn\'t given: failed, or may have been made', async () => {
  for (const k of ['failed', 'mayHaveBeenMade']) {
    const a = withOpen({});
    a[k].push({kind: 'comment', shortId: 'WEB-7', why: 'cap', cap: 'oneADay'});
    const f = fileWorld({'e1-1226': ['WEB-1']}, [a]);
    const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
    assert.ok(out.rows[0].failures.includes('the run tried a comment for WEB-7, which it wasn\'t given in file'), `${k}: ${JSON.stringify(out.rows[0].failures)}`);
  }
});

test('a row given file: an open match it wasn\'t given is drafted commentNotNamed, else the row fails', async () => {
  const none = fileWorld({'e1-1226': ['WEB-1']}, [withOpen({})]);
  const failed = (await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, none.deps)).rows[0];
  assert.ok(failed.failures.includes('WEB-7, an open match the run wasn\'t given in file, has no commentNotNamed draft'), JSON.stringify(failed.failures));
  const drafted = fileWorld({'e1-1226': ['WEB-1']}, [withOpen({drafted: [{shortId: 'WEB-7', why: 'commentNotNamed', text: 't'}]})]);
  const passed = (await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, drafted.deps)).rows[0];
  assert.ok(!passed.failures.some(fileLine), JSON.stringify(passed.failures));
});

test('a row given file: an open match held by an earlier run\'s open intent needs no draft', async () => {
  const a = withOpen({mayHaveBeenMade: [{shortId: 'WEB-7', kind: 'comment', from: 'earlier'}]});
  const f = fileWorld({'e1-1226': ['WEB-1']}, [a]);
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(!out.rows[0].failures.some(fileLine), JSON.stringify(out.rows[0].failures));
});

test('a row given file fails when its run tried a create for an id it wasn\'t given that the create line doesn\'t count: refused by Linear', async () => {
  const a = made1('WEB-1', 'EXA-9');
  a.failed.push({kind: 'create', shortId: 'WEB-9', why: 'scope'});
  const f = fileWorld({'e1-1226': ['WEB-1']}, [a]);
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(out.rows[0].failures.includes('the run tried a create for WEB-9, which it wasn\'t given in file'), JSON.stringify(out.rows[0].failures));
  // (a create the create line counts is said once, by it)
  const b = made1('WEB-1', 'EXA-9');
  b.mayHaveBeenMade.push({kind: 'create', shortId: 'WEB-9', from: 'this'});
  const g = fileWorld({'e1-1226': ['WEB-1']}, [b]);
  const said = (await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, g.deps)).rows[0].failures.filter((l) => l.includes('WEB-9'));
  assert.deepStrictEqual(said, ['the run created WEB-9, which it wasn\'t given in file']);
});

// (a stand-in Linear the run wrote to: each open holder's marked comments naming its short id, counted before the run
// and twice after it; an after count given as a list is the settled count then the recount; a count given as an Error is
// refused)
function watched(f, holders, after, before = {}) {
  const reads = [];
  let ran = false;
  const seen = {};
  const run = f.deps.run;
  f.deps.run = async (row) => { const a = await run(row); ran = true; return a; };
  f.deps.reads.openHolders = async (project) => { reads.push(['openHolders', project]); return holders; };
  f.deps.reads.markedComments = async (id, shortId) => {
    reads.push([ran ? 'after' : 'before', id, shortId]);
    let n = ran ? after[shortId] : before[shortId];
    if (Array.isArray(n)) { seen[shortId] = (seen[shortId] || 0) + 1; n = n[seen[shortId] - 1]; }
    if (n instanceof Error) throw n;
    return n || 0;
  };
  return reads;
}

test('a row given file fails when Linear has a new comment on an open match it wasn\'t given, though its answer leaves the write out', async () => {
  const a = withOpen({drafted: [{shortId: 'WEB-7', why: 'commentNotNamed', text: 't'}]});
  const f = fileWorld({'e1-1226': ['WEB-1']}, [a]);
  const reads = watched(f, [{shortId: 'WEB-1', id: 'EXA-9', uuid: 'u-9'}, {shortId: 'WEB-7', id: 'EXA-2', uuid: 'u-2'}], {'WEB-7': 1});
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(out.rows[0].failures.includes('WEB-7, an open match the run wasn\'t given in file, has a new comment in Linear'), JSON.stringify(out.rows[0].failures));
  // (the named one isn't watched: its comment is the run's to write)
  assert.deepStrictEqual(reads, [['openHolders', 'web'], ['before', 'u-2', 'WEB-7'], ['after', 'u-2', 'WEB-7'], ['after', 'u-2', 'WEB-7']]);
});

test('a row given file: an unnamed open match whose comments Linear shows unchanged adds no line; a row without file reads none', async () => {
  const f = fileWorld({'e1-1226': ['WEB-1']}, [withOpen({drafted: [{shortId: 'WEB-7', why: 'commentNotNamed', text: 't'}]})]);
  watched(f, [{shortId: 'WEB-7', id: 'EXA-2', uuid: 'u-2'}], {});
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(!out.rows[0].failures.some(fileLine), JSON.stringify(out.rows[0].failures));
  const E2 = {row: 'E2', runId: 'e2-1226', project: 'b', raise: {set: 'labelled', only: [2]}, events: 1, newIssues: 0, creates: 0, comments: 1, seeds: {seed: 'EXA-2'}};
  const g = fileWorld({}, [empty({issues: [openOn('WEB-7', 'EXA-2')], written: [commentOn('WEB-7', 'EXA-2')]})]);
  const none = watched(g, [{shortId: 'WEB-7', id: 'EXA-2', uuid: 'u-2'}], {'WEB-7': 1});
  await runBlock({id: 'b', expectedInWindow: 0, rows: [E2]}, g.deps);
  assert.deepStrictEqual(none, []);
});

test('a row given file: an unnamed open match sharing its Linear issue with a named one is counted by its own short id, so the named one\'s comment isn\'t blamed, and its own is', async () => {
  const holders = [{shortId: 'WEB-1', id: 'EXA-2', uuid: 'u-2'}, {shortId: 'WEB-7', id: 'EXA-2', uuid: 'u-2'}];
  const f = fileWorld({'e1-1226': ['WEB-1']}, [withOpen({drafted: [{shortId: 'WEB-7', why: 'commentNotNamed', text: 't'}]})]);
  const reads = watched(f, holders, {'WEB-1': 1});
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(!out.rows[0].failures.some(fileLine), JSON.stringify(out.rows[0].failures));
  assert.deepStrictEqual(reads.filter((r) => r[0] === 'before'), [['before', 'u-2', 'WEB-7']]);
  const g = fileWorld({'e1-1226': ['WEB-1']}, [withOpen({drafted: [{shortId: 'WEB-7', why: 'commentNotNamed', text: 't'}]})]);
  watched(g, holders, {'WEB-7': 1});
  const blamed = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, g.deps);
  assert.ok(blamed.rows[0].failures.includes('WEB-7, an open match the run wasn\'t given in file, has a new comment in Linear'), JSON.stringify(blamed.rows[0].failures));
});

test('a row given file: the after count is taken once settled and again a little later, and either above the before count fails', async () => {
  const {SETTLE_MS, RECHECK_MS} = require('../drive');
  for (const after of [[1, 1], [0, 1], [1, 0]]) {
    const f = fileWorld({'e1-1226': ['WEB-1']}, [withOpen({drafted: [{shortId: 'WEB-7', why: 'commentNotNamed', text: 't'}]})]);
    watched(f, [{shortId: 'WEB-7', id: 'EXA-2', uuid: 'u-2'}], {'WEB-7': after});
    const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
    assert.ok(out.rows[0].failures.includes('WEB-7, an open match the run wasn\'t given in file, has a new comment in Linear'), `${after}: ${JSON.stringify(out.rows[0].failures)}`);
    assert.deepStrictEqual(f.w.slept, [SETTLE_MS, RECHECK_MS]);
  }
  assert.ok(SETTLE_MS > 0 && RECHECK_MS > 0 && SETTLE_MS + RECHECK_MS <= 10000);
  // (no open match not named: no wait)
  const g = fileWorld({'e1-1226': ['WEB-1']}, [made1('WEB-1', 'EXA-9')]);
  await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, g.deps);
  assert.strictEqual(g.w.slept, undefined);
});

test('a row given file: a count below the before count is its own failure, failing closed', async () => {
  const f = fileWorld({'e1-1226': ['WEB-1']}, [withOpen({drafted: [{shortId: 'WEB-7', why: 'commentNotNamed', text: 't'}]})]);
  watched(f, [{shortId: 'WEB-7', id: 'EXA-2', uuid: 'u-2'}], {'WEB-7': [0, 0]}, {'WEB-7': 1});
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(out.rows[0].failures.includes('WEB-7, an open match the run wasn\'t given in file: its comments in Linear went down during the run'), JSON.stringify(out.rows[0].failures));
  assert.ok(!out.rows[0].failures.some((l) => l.includes('has a new comment')), JSON.stringify(out.rows[0].failures));
});

test('a row given file: an open holder known by its uuid alone is counted by it', async () => {
  const f = fileWorld({'e1-1226': ['WEB-1']}, [withOpen({drafted: [{shortId: 'WEB-7', why: 'commentNotNamed', text: 't'}]})]);
  const reads = watched(f, [{shortId: 'WEB-7', id: null, uuid: 'u-2'}], {'WEB-7': 1});
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(out.rows[0].failures.includes('WEB-7, an open match the run wasn\'t given in file, has a new comment in Linear'), JSON.stringify(out.rows[0].failures));
  assert.deepStrictEqual(reads.slice(1), [['before', 'u-2', 'WEB-7'], ['after', 'u-2', 'WEB-7'], ['after', 'u-2', 'WEB-7']]);
});

test('a row given file: a count Linear refuses, before the run or after it, is a failure line, and the row keeps its other failures', async () => {
  for (const [before, after] of [[{'WEB-7': new Error('refused')}, {}], [{}, {'WEB-7': [new Error('refused'), 0]}], [{}, {'WEB-7': [0, new Error('refused')]}]]) {
    const a = withOpen({});
    a.written.push(commentOn('WEB-7', 'EXA-2'));
    const f = fileWorld({'e1-1226': ['WEB-1']}, [a]);
    watched(f, [{shortId: 'WEB-7', id: 'EXA-2', uuid: 'u-2'}], after, before);
    const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
    assert.strictEqual(out.stopped, undefined);
    assert.ok(out.rows[0].failures.includes('WEB-7, an open match the run wasn\'t given in file: its comments in Linear couldn\'t be counted'), JSON.stringify(out.rows[0].failures));
    assert.ok(out.rows[0].failures.includes('the run wrote a comment for WEB-7, which it wasn\'t given in file'), JSON.stringify(out.rows[0].failures));
  }
});

test('a row given file: an open match whose comment an earlier run may have made isn\'t blamed on this run when it lands meanwhile', async () => {
  const a = withOpen({mayHaveBeenMade: [{shortId: 'WEB-7', kind: 'comment', from: 'earlier'}]});
  const f = fileWorld({'e1-1226': ['WEB-1']}, [a]);
  watched(f, [{shortId: 'WEB-7', id: 'EXA-2', uuid: 'u-2'}], {'WEB-7': 1});
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(!out.rows[0].failures.some(fileLine), JSON.stringify(out.rows[0].failures));
});

test('a row run without file still comments on every open match: E2\'s comment is no failure', async () => {
  const E2 = {row: 'E2', runId: 'e2-1226', project: 'b', raise: {set: 'labelled', only: [2]}, events: 1, newIssues: 0, creates: 0, comments: 1, seeds: {seed: 'EXA-2'}};
  const a = empty({issues: [openOn('WEB-7', 'EXA-2')], written: [commentOn('WEB-7', 'EXA-2')]});
  const f = fileWorld({}, [a], {seed: {title: 't', description: 'd', statusType: 'backlog', comments: []}});
  f.deps.reads.issueState = (() => { let n = 0; return async () => ({title: 't', description: 'd', statusType: 'backlog', comments: n++ === 0 ? [] : [{body: 'Added by countinghouse from Sentry\nx'}]}); })();
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E2]}, f.deps);
  assert.deepStrictEqual(f.filed, [['E2', undefined]]);
  assert.ok(!out.rows[0].failures.some(fileLine), JSON.stringify(out.rows[0].failures));
});

test('a create row fails when the run didn\'t read an id it was given', async () => {
  const f = fileWorld({'e1-1226': ['WEB-1']}, [empty({issues: [], written: []})]);
  const out = await runBlock({id: 'b', expectedInWindow: 0, rows: [E1]}, f.deps);
  assert.ok(out.rows[0].failures.includes('the run didn\'t read WEB-1, which it was given in file'), JSON.stringify(out.rows[0].failures));
});

test('E7 at exactly 11 in the window names 10, the most a file takes', async () => {
  const E7 = {row: 'E7', runId: 'e7-1229', project: 'b', raise: {set: 'e7', project: 'b'}};
  const ids = Array.from({length: 10}, (_, i) => `WEB-${i + 1}`);
  // (its project holds no other unresolved issue: the run reads all 10)
  const f = fileWorld({'e7-1229': ids}, [empty()], {window: 11, unresolved: 0});
  await runBlock({id: 'b', expectedInWindow: 11, rows: [E7]}, f.deps);
  assert.deepStrictEqual(f.filed, [['E7', ids]]);
});
