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
    },
    raise: async (row) => { events.push(`raise ${row.row}`); return {sent: row.newIssues, at: new Date(NOW).toISOString()}; },
    waitIngest: async (row) => { events.push(`wait ${row.row}`); },
    run: async (row) => {
      events.push(`run ${row.row}`);
      const a = w.answers.shift();
      for (const x of a.written.filter((y) => y.kind === 'create')) { w.window += 1; w.workspace += 1; w.marked = [...w.marked, {id: x.identifier, teamId: TEAM, title: `Sentry ${x.shortId}: e mk-${row.runId}`, description: 'x', statusType: 'backlog'}]; }
      return a;
    },
    log: (line) => events.push(`log ${line.target} ${line.count} ${line.whatFor} ${line.total}`),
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
  assert.match((await runBlock({id: 'b', expectedInWindow: 20, rows: [E7]}, full.deps)).refused, /E7: the window already holds 20/);
});

test('a walk block runs in a fresh home only: K1, then K2 the same run again at once, each checked by the walk\'s rules', async () => {
  const K1 = {row: 'K1', runId: 'walk-1231', project: 'b', raise: {set: 'walk'}, newIssues: 1, creates: 1, comments: 0};
  const K2 = {row: 'K2', again: true, runId: 'walk-1231', project: 'b', newIssues: 0, creates: 0, comments: 0};
  const secret = ['fake', 'walk', 'secret', '2'].join('-');
  const first = empty({written: [created('WEB-1', 'EXA-9')]});
  const second = empty({writtenEarlier: [{kind: 'create', shortId: 'WEB-1', identifier: 'EXA-9', linearId: 'u', url: 'https://linear.app/acme-example/issue/EXA-9', at: 1, text: 't'}],
    failed: [{kind: 'create', why: 'dup', shortId: 'WEB-1', text: require('../../../lib/texts').failedText({why: 'dup', kind: 'create'})}]});
  const warm = world();
  assert.match((await runBlock({id: 'w', walk: true, rows: [K1, K2]}, warm.deps)).refused, /the walk runs only in a fresh home/);
  const {deps} = world({store: null, answers: [first, second]});
  deps.secrets = (row) => { assert.strictEqual(row.row, 'K1'); return {secrets: [secret]}; };
  let raised = 0;
  deps.reads.openMatches = async () => ({issues: raised, open: 0, undecided: 0});
  deps.reads.sentryText = async () => JSON.stringify({t: secret});
  deps.reads.searchHits = async () => 0;
  const run = deps.run;
  deps.run = async (row) => { const a = await run(row); raised = 1; deps.reads.marked = async () => [{id: 'EXA-9', title: 'Sentry WEB-1: x', description: '> x <secret>'}]; return a; };
  const out = await runBlock({id: 'w', walk: true, rows: [K1, K2]}, deps);
  assert.strictEqual(out.refused, undefined);
  assert.deepStrictEqual(out.rows.map((r) => [r.row, r.failures]), [['K1', []], ['K2', []]]);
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

test('K1 is refused before its raise when its raised entries hold no secret line that redact masks', async () => {
  const K1 = {row: 'K1', runId: 'walk-1231', project: 'b', raise: {set: 'e9', only: [5, 12], project: 'b'}, newIssues: 2, creates: 2, comments: 0};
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
