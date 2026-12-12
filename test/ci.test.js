'use strict';
// lib/ci.js: each issue's CI part, on a ctx whose listRuns and failedJobs answers come from the row. The release's
// commit comes from the seam (releaseCommit); the GitHub part of each issue (githubPhase's states) decides off and
// noRepo, and the repository.
const test = require('node:test');
const assert = require('node:assert');
const {ciPhase, releaseCommit, LIST_RUNS, FAILED_JOBS, RUN_COMMITS, FAILED_RUNS_READ, CLEAN_MS, NAMES_CLEANED} = require('../lib/ci');
const {PH} = require('../lib/batch');
const {RESERVE_MS} = require('../lib/github');
const {CI_RUNS_LISTED} = require('../lib/issue-report');

const T0 = Date.parse('2026-12-01T12:00:00Z');
const REPO = 'acme-example/api';
const SHA = (c) => c.repeat(40);
const COMMIT = SHA('a');
const issue = (n, over = {}) => ({shortId: `ACME-API-${n}`, project: 'acme-api', linear: {match: null, possibleMatch: null}, ...over});
const noHistory = {state: 'noHistory', repo: REPO, source: 'setting', givenNotUsed: false};
let next = 1;
const runOf = (conclusion, commit = COMMIT, over = {}) => ({runId: String(next++), conclusion, commit, branch: 'main', createdAt: '2026-11-30T10:00:00Z',
  workflow: 'CI', event: 'push', url: 'https://github.invalid/r', ...over});
const job = (name, conclusion = 'failure') => ({jobId: String(next++), name, conclusion, steps: []});
const jobsOf = (jobs) => ({jobs, cancelledJobs: [], cancelledCount: 0, passed: {count: 0, names: []}});
const refusal = (code, details) => Object.assign(new Error(code), details === undefined ? {code} : {code, details});

// a ctx whose answers come from `runs(args)` (listRuns), `jobs(args)` (failedJobs) and `commits(args)` (runCommits): an
// answer, or an Error to throw
function ctxOf({runs = () => ({runs: []}), jobs = () => jobsOf([]), commits = (args) => ({commit: args.commit, authorLogin: null})} = {}) {
  const log = [];
  const ctx = {
    settings: {githubRepos: `acme-api=${REPO}`},
    async call(address, args) {
      log.push([address, args]);
      await new Promise((r) => setImmediate(r));
      const a = await (address === LIST_RUNS ? runs(args) : address === FAILED_JOBS ? jobs(args) : address === RUN_COMMITS ? commits(args)
        : assert.fail(`no call to ${address}`));
      if (a instanceof Error) throw a;
      return {output: a};
    }
  };
  return {ctx, log, calls: (address) => log.filter(([a]) => a === address).map(([, args]) => args)};
}
function timerOf() {
  const t = {at: null};
  let resolve;
  const reached = new Promise((r) => { resolve = r; });
  t.timer = (at) => { t.at = at; return {reached, cancel: () => {}}; };
  t.fire = () => resolve();
  return t;
}
const run = (ctx, issues, githubs, {commit = () => COMMIT, notAfter = T0 + 37000, clock = () => T0, timer = timerOf().timer,
  settingValue = `acme-api=${REPO}`, clean = async (names) => names} = {}) =>
  ciPhase(ctx, issues, githubs, {projects: [...new Set(issues.map((i) => i.project))], settingValue, given: null, notAfter, clock, timer, clean, releaseCommit: commit});
const one = async (rows, {github = noHistory, ...opts} = {}) => {
  const c = ctxOf(rows);
  const {states: [state], off} = await run(c.ctx, [issue(1)], [github], opts);
  return {state, off, ...c};
};

test('the release\'s commit is recentIssues\' releaseCommit: 40 lower-case hex, or null when no full sha names the release; any other value is a release not read', () => {
  assert.strictEqual(releaseCommit(issue(1, {releaseCommit: COMMIT})), COMMIT);
  assert.strictEqual(releaseCommit(issue(1, {releaseCommit: null})), null);
  for (const releaseCommit_ of [undefined, '', 'abc1234', SHA('a').slice(1), SHA('A'), 7, {}, [COMMIT]]) {
    assert.throws(() => releaseCommit(issue(1, {releaseCommit: releaseCommit_})), String(releaseCommit_));
  }
  const missing = issue(1);
  assert.throws(() => releaseCommit(missing), 'no releaseCommit key: not read');
});

test('through ciPhase, by default: an issue\'s releaseCommit is its commit; a value not read gives unread with no commit', async () => {
  const c = ctxOf({runs: () => ({runs: [runOf('success')]})});
  const {states} = await ciPhase(c.ctx, [issue(1, {releaseCommit: COMMIT}), issue(2, {releaseCommit: null}), issue(3, {releaseCommit: 'abc1234'})], [noHistory, noHistory, noHistory],
    {projects: ['acme-api'], settingValue: `acme-api=${REPO}`, given: null, notAfter: T0 + 37000, clock: () => T0, timer: timerOf().timer, clean: async (names) => names});
  assert.deepStrictEqual(states, [{state: 'passed', repo: REPO, commit: COMMIT}, {state: 'noCommit'}, {state: 'unread', repo: REPO, commit: null}]);
});

test('GitHub off or no repository: the CI part is the same, and no call is made', async () => {
  for (const github of [{state: 'off'}, {state: 'noRepo', why: 'unset'}, {state: 'noRepo', why: 'unreadable'}]) {
    const {state, log} = await one({}, {github});
    assert.deepStrictEqual(state, {state: github.state});
    assert.strictEqual(log.length, 0);
  }
});

test('a release commit not exactly 40 lower-case hex, or none: noCommit, and no call is made', async () => {
  for (const commit of [null, undefined, '', 'abc123', 'abc1234', SHA('a').slice(1), SHA('a') + 'a', SHA('A'), 'abc123g', ` ${SHA('a').slice(1)}`, 7, {}]) {
    const {state, log} = await one({}, {commit: () => commit});
    assert.deepStrictEqual(state, {state: 'noCommit'}, String(commit));
    assert.strictEqual(log.length, 0);
  }
});

test('one listRuns call of 100 runs per repository, whatever the number of issues; the commit is matched here', async () => {
  assert.strictEqual(CI_RUNS_LISTED, 100);
  const c = ctxOf({runs: () => ({runs: [runOf('success')]})});
  const {states} = await run(c.ctx, [issue(1), issue(2), issue(3)], [noHistory, noHistory, noHistory]);
  assert.deepStrictEqual(c.calls(LIST_RUNS), [{repo: REPO, limit: 100}]);
  assert.deepStrictEqual(states, [1, 2, 3].map(() => ({state: 'passed', repo: REPO, commit: COMMIT})));
});

test('no run for the commit among those listed, and it is a commit of the repository (runCommits): notFound', async () => {
  const {state, calls} = await one({runs: () => ({runs: [runOf('failure', SHA('b')), runOf('success', SHA('c'))]})}, {commit: () => SHA('d')});
  assert.deepStrictEqual(state, {state: 'notFound', repo: REPO, commit: SHA('d')});
  assert.deepStrictEqual(calls(RUN_COMMITS), [{repo: REPO, commit: SHA('d')}]);
});

test('no run for the commit, and GitHub answers definitely that there is no such commit (COMMIT_NOT_FOUND, status 422): notInRepo', async () => {
  const {state} = await one({commits: () => refusal('COMMIT_NOT_FOUND', {status: 422, serverText: 'No commit found for SHA'})});
  assert.deepStrictEqual(state, {state: 'notInRepo', repo: REPO, commit: COMMIT});
});

test('never a false notInRepo: a 404 (a repository whose contents the token can\'t see answers the same), the sha-mismatch path (a branch of that name, say) or any COMMIT_NOT_FOUND not definite is unread', async () => {
  for (const details of [{status: 404, serverText: 'Not Found'}, undefined, {}, {status: '422'}, {status: null}, null]) {
    const {state} = await one({commits: () => refusal('COMMIT_NOT_FOUND', details)});
    assert.deepStrictEqual(state, {state: 'unread', repo: REPO, commit: COMMIT}, JSON.stringify(details));
  }
});

test('runCommits only when no run matched, once per repository and commit; refused, failing or outside its shape: unread', async () => {
  const matched = await one({runs: () => ({runs: [runOf('success')]})});
  assert.deepStrictEqual(matched.calls(RUN_COMMITS), []);
  const c = ctxOf();
  const {states} = await run(c.ctx, [issue(1), issue(2)], [noHistory, noHistory]);
  assert.deepStrictEqual(c.calls(RUN_COMMITS), [{repo: REPO, commit: COMMIT}]);
  assert.deepStrictEqual(states, [1, 2].map(() => ({state: 'notFound', repo: REPO, commit: COMMIT})));
  for (const commits of [() => refusal('REMOTE_FAILED'), () => new Error('reset'), () => ({commit: SHA('b'), authorLogin: null}), () => ({authorLogin: null}), () => null]) {
    const {state} = await one({commits});
    assert.deepStrictEqual(state, {state: 'unread', repo: REPO, commit: COMMIT}, String(commits));
  }
});

test('a run whose commit only starts the same as the release\'s is not its run: matched whole', async () => {
  const near = `${COMMIT.slice(0, 39)}b`;
  const {state} = await one({runs: () => ({runs: [runOf('failure', near)]})});
  assert.deepStrictEqual(state, {state: 'notFound', repo: REPO, commit: COMMIT});
});

test('the state is decided from every matched run among the 100: 6 runs for the commit, only the 6th failed, is failed', async () => {
  const runs = [runOf('success'), runOf('success'), runOf('success'), runOf('success'), runOf('success'), runOf('failure')];
  const {state, calls} = await one({runs: () => ({runs}), jobs: () => jobsOf([job('e2e')])});
  assert.deepStrictEqual(state, {state: 'failed', repo: REPO, commit: COMMIT, jobs: ['e2e'], more: 0, runsFailed: 1});
  assert.deepStrictEqual(calls(FAILED_JOBS), [{repo: REPO, runId: runs[5].runId}]);
  const late = await one({runs: () => ({runs: [...runs.slice(0, 5), runOf(null)]})});
  assert.deepStrictEqual(late.state, {state: 'running', repo: REPO, commit: COMMIT}, 'a 6th run not finished: never passed');
  const odd = await one({runs: () => ({runs: [...runs.slice(0, 5), runOf('cancelled')]})});
  assert.deepStrictEqual(odd.state, {state: 'unclear', repo: REPO, commit: COMMIT}, 'a 6th run cancelled');
});

test('failedJobs is asked for the 5 newest failed runs only; runsFailed counts every failed run, and names and more come from the 5 read', async () => {
  assert.strictEqual(FAILED_RUNS_READ, 5);
  const runs = [runOf('success'), ...[1, 2, 3, 4, 5, 6, 7].map(() => runOf('failure'))];
  const byRun = new Map(runs.slice(1).map((r, k) => [r.runId, [job(`job${k}`)]]));
  const {state, calls} = await one({runs: () => ({runs}), jobs: ({runId}) => jobsOf(byRun.get(runId))});
  assert.deepStrictEqual(calls(FAILED_JOBS).map((a) => a.runId), runs.slice(1, 6).map((r) => r.runId));
  assert.deepStrictEqual(state, {state: 'failed', repo: REPO, commit: COMMIT, jobs: ['job0', 'job1', 'job2'], more: 2, runsFailed: 7});
});

test('issues on the same failed commit: one failedJobs call per run, shared, so every such issue gets the same answer', async () => {
  const runs = [runOf('failure'), runOf('timed_out')];
  const byRun = {[runs[0].runId]: [job('build')], [runs[1].runId]: [job('test (22)', 'timed_out')]};
  const c = ctxOf({runs: () => ({runs}), jobs: ({runId}) => jobsOf(byRun[runId])});
  const {states} = await run(c.ctx, [issue(1), issue(2), issue(3)], [noHistory, noHistory, noHistory]);
  assert.deepStrictEqual(c.calls(FAILED_JOBS).map((a) => a.runId).sort(), runs.map((r) => r.runId).sort());
  for (const s of states) assert.deepStrictEqual(s, {state: 'failed', repo: REPO, commit: COMMIT, jobs: ['build', 'test (22)'], more: 0, runsFailed: 2});
  // one run's jobs refused: each issue on that commit is unread, with that one call made
  const d = ctxOf({runs: () => ({runs}), jobs: ({runId}) => (runId === runs[1].runId ? refusal('REMOTE_FAILED') : jobsOf(byRun[runId]))});
  const refused = await run(d.ctx, [issue(1), issue(2)], [noHistory, noHistory]);
  assert.deepStrictEqual(refused.states, [1, 2].map(() => ({state: 'unread', repo: REPO, commit: COMMIT})));
  assert.strictEqual(d.calls(FAILED_JOBS).length, 2);
});

test('failed: failedJobs asked only for runs that failed or timed out; the first 3 distinct names across runs, and how many more', async () => {
  const runs = [runOf('failure'), runOf('success'), runOf('timed_out')];
  const byRun = {[runs[0].runId]: [job('build'), job('lint'), job('build')], [runs[2].runId]: [job('lint'), job('test (22)', 'timed_out'), job('e2e'), job('docs')]};
  const {state, calls} = await one({runs: () => ({runs}), jobs: ({runId}) => jobsOf(byRun[runId])});
  assert.deepStrictEqual(state, {state: 'failed', repo: REPO, commit: COMMIT, jobs: ['build', 'lint', 'test (22)'], more: 2, runsFailed: 2});
  assert.deepStrictEqual(calls(FAILED_JOBS).map((a) => a.runId).sort(), [runs[0].runId, runs[2].runId].sort());
});

test('job names are distinct as the draft shows them (made plain and cut), and a name nothing is left of is not listed', async () => {
  const runs = [runOf('failure')];
  const long = 'x'.repeat(150);
  const {state} = await one({runs: () => ({runs}), jobs: () => jobsOf([job('**build**'), job('build'), job('**'), job(`${long}a`), job(`${long}b`)])});
  assert.deepStrictEqual(state, {state: 'failed', repo: REPO, commit: COMMIT, jobs: ['**build**', `${long}a`], more: 0, runsFailed: 1});
});

test('a run that failed with no failed job listed, or failed at startup: failed, no failed job named', async () => {
  let r = await one({runs: () => ({runs: [runOf('failure')]}), jobs: () => jobsOf([])});
  assert.deepStrictEqual(r.state, {state: 'failed', repo: REPO, commit: COMMIT, jobs: [], more: 0, runsFailed: 1});
  r = await one({runs: () => ({runs: [runOf('startup_failure')]})});
  assert.deepStrictEqual(r.state, {state: 'failed', repo: REPO, commit: COMMIT, jobs: [], more: 0, runsFailed: 1});
  assert.strictEqual(r.calls(FAILED_JOBS).length, 0);
});

test('a run not finished and none failed: running, never passed; a failure beside it is still failed', async () => {
  let r = await one({runs: () => ({runs: [runOf(null)]})});
  assert.deepStrictEqual(r.state, {state: 'running', repo: REPO, commit: COMMIT});
  r = await one({runs: () => ({runs: [runOf('success'), runOf(null), runOf('success')]})});
  assert.deepStrictEqual(r.state, {state: 'running', repo: REPO, commit: COMMIT});
  r = await one({runs: () => ({runs: [runOf(null), runOf('failure')]}), jobs: () => jobsOf([job('build')])});
  assert.deepStrictEqual(r.state, {state: 'failed', repo: REPO, commit: COMMIT, jobs: ['build'], more: 0, runsFailed: 1});
});

test('passed only when every matched run finished as success, neutral or skipped', async () => {
  const r = await one({runs: () => ({runs: [runOf('success'), runOf('neutral'), runOf('skipped')]})});
  assert.deepStrictEqual(r.state, {state: 'passed', repo: REPO, commit: COMMIT});
});

test('a run cancelled, waiting for approval, stale or of a conclusion not known here, and none failed: unclear, never passed', async () => {
  for (const c of ['cancelled', 'action_required', 'stale', 'something_new']) {
    const r = await one({runs: () => ({runs: [runOf('success'), runOf(c)]})});
    assert.deepStrictEqual(r.state, {state: 'unclear', repo: REPO, commit: COMMIT}, c);
  }
});

test('the order: any run failed is failed; else any unclear is unclear; else any not finished is running', async () => {
  let r = await one({runs: () => ({runs: [runOf('cancelled'), runOf('failure')]}), jobs: () => jobsOf([job('build')])});
  assert.deepStrictEqual(r.state, {state: 'failed', repo: REPO, commit: COMMIT, jobs: ['build'], more: 0, runsFailed: 1});
  r = await one({runs: () => ({runs: [runOf(null), runOf('cancelled')]})});
  assert.deepStrictEqual(r.state, {state: 'unclear', repo: REPO, commit: COMMIT});
  r = await one({runs: () => ({runs: [runOf('startup_failure'), runOf('cancelled')]})});
  assert.deepStrictEqual(r.state, {state: 'failed', repo: REPO, commit: COMMIT, jobs: [], more: 0, runsFailed: 1});
});

test('a call refused or failing, or an answer outside its shape: unread, never a partial answer', async () => {
  const rows = [
    {runs: () => refusal('REMOTE_FAILED')},
    {runs: () => ({})},
    {runs: () => ({runs: 'x'})},
    {runs: () => ({runs: [runOf('success', 'abc1234')]})},
    {runs: () => ({runs: [runOf('success', SHA('A'))]})},
    {runs: () => ({runs: [runOf(7)]})},
    {runs: () => ({runs: [{...runOf('success'), runId: 12}]})},
    {runs: () => ({runs: [null]})},
    {runs: () => ({runs: [runOf('failure')]}), jobs: () => refusal('REMOTE_ANSWER_INVALID')},
    {runs: () => ({runs: [runOf('failure')]}), jobs: () => ({})},
    {runs: () => ({runs: [runOf('failure')]}), jobs: () => jobsOf([{...job('build'), name: 7}])},
    {runs: () => ({runs: [runOf('failure')]}), jobs: () => jobsOf([null])}
  ];
  for (const [k, row] of rows.entries()) {
    const {state} = await one(row);
    assert.deepStrictEqual(state, {state: 'unread', repo: REPO, commit: COMMIT}, `row ${k}`);
  }
});

test('one failedJobs refused among several: the issue is unread, not failed with the rest', async () => {
  const runs = [runOf('failure'), runOf('failure')];
  const {state} = await one({runs: () => ({runs}), jobs: ({runId}) => (runId === runs[1].runId ? refusal('REMOTE_FAILED') : jobsOf([job('build')]))});
  assert.deepStrictEqual(state, {state: 'unread', repo: REPO, commit: COMMIT});
});

test('the repository is the GitHub part\'s, or with no file to check the project\'s from the setting', async () => {
  const c = ctxOf({runs: () => ({runs: [runOf('success')]})});
  const {states: [state]} = await run(c.ctx, [issue(1)], [{state: 'noFiles'}], {settingValue: 'acme-api=acme-example/web'});
  assert.deepStrictEqual(state, {state: 'passed', repo: 'acme-example/web', commit: COMMIT});
  assert.deepStrictEqual(c.calls(LIST_RUNS), [{repo: 'acme-example/web', limit: 100}]);
});

test('at or past the GitHub part\'s cutoff no call starts; a call not answered by it is unread, and a later answer changes nothing', async () => {
  const at = T0 + 37000;
  const past = await one({runs: () => ({runs: [runOf('success')]})}, {notAfter: at, clock: () => at - RESERVE_MS - CLEAN_MS});
  assert.deepStrictEqual(past.state, {state: 'unread', repo: REPO, commit: COMMIT});
  assert.strictEqual(past.log.length, 0);
  const t = timerOf();
  let answer;
  const c = ctxOf({runs: () => new Promise((r) => { answer = r; })});
  const pending = run(c.ctx, [issue(1)], [noHistory], {timer: t.timer});
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(t.at, at - RESERVE_MS - CLEAN_MS);
  t.fire();
  const {states: [state]} = await pending;
  answer({runs: [runOf('success')]});
  assert.deepStrictEqual(state, {state: 'unread', repo: REPO, commit: COMMIT});
});

test('an issue that gets a comment on its open match is read after the others, and states stay in order', async () => {
  const c = ctxOf({runs: () => ({runs: [runOf('success')]})});
  const open = {match: {id: 'ENG-1', title: null, state: null, open: true, linkedBySentry: false}, possibleMatch: null};
  const {states} = await run(c.ctx, [issue(1, {linear: open, project: 'web'}), issue(2)],
    [{state: 'noHistory', repo: 'acme-example/web', source: 'setting', givenNotUsed: false}, noHistory],
    {settingValue: `acme-api=${REPO};web=acme-example/web`});
  assert.deepStrictEqual(c.calls(LIST_RUNS).map((a) => a.repo), [REPO, 'acme-example/web']);
  assert.deepStrictEqual(states.map((s) => s.repo), ['acme-example/web', REPO]);
});

test('a release that couldn\'t be read (the seam throws): unread with no commit, and no call is made', async () => {
  const {state, log} = await one({}, {commit: () => { throw new Error('release not read'); }});
  assert.deepStrictEqual(state, {state: 'unread', repo: REPO, commit: null});
  assert.strictEqual(log.length, 0);
});

test('no GitHub token, though the GitHub part made no call (every issue noFiles): every CI part is off, and the run says off for the caller to turn the GitHub part off too', async () => {
  const c = ctxOf({runs: () => refusal('REMOTE_CREDENTIAL_MISSING')});
  const {states, off} = await run(c.ctx, [issue(1), issue(2)], [{state: 'noFiles'}, {state: 'noFiles'}]);
  assert.strictEqual(off, true);
  assert.deepStrictEqual(states, [{state: 'off'}, {state: 'off'}]);
});

test('no GitHub key allowed, though the GitHub part made no call: each CI part is unread, and the run says notAllowed for the caller to decide', async () => {
  const c = ctxOf({runs: () => refusal('REMOTE_CREDENTIAL_NOT_ALLOWED')});
  const {states, off, notAllowed, ciRead} = await run(c.ctx, [issue(1), issue(2)], [{state: 'noFiles'}, {state: 'noFiles'}]);
  assert.deepStrictEqual([off, notAllowed, ciRead], [false, true, false]);
  assert.deepStrictEqual(states.map((s) => s.state), ['unread', 'unread']);
});

test('a GitHub part notAllowed: its CI part is notAllowed, and no CI call is made', async () => {
  const {state, log} = await one({}, {github: {state: 'notAllowed'}});
  assert.deepStrictEqual(state, {state: 'notAllowed'});
  assert.strictEqual(log.length, 0);
});

test('another refusal of listRuns is no run-wide off: that issue is unread', async () => {
  const {state, off} = await one({runs: () => refusal('REMOTE_FAILED')});
  assert.deepStrictEqual(state, {state: 'unread', repo: REPO, commit: COMMIT});
  assert.strictEqual(off, false);
});

test('every failed job\'s name is cleaned whole, in one batch for the run, before names are compared or cut', async () => {
  const long = 'n'.repeat(140);
  const runs = [runOf('failure'), runOf('failure', SHA('b'))];
  const byRun = {[runs[0].runId]: [job('deploy one'), job('deploy two'), job(long), job('build'), job('lint')], [runs[1].runId]: [job('build'), job('e2e')]};
  const c = ctxOf({runs: () => ({runs}), jobs: ({runId}) => jobsOf(byRun[runId])});
  const asked = [];
  const clean = async (names) => { asked.push(names.slice()); return names.map((n) => n.replace(/^deploy .*/, 'deploy <secret>').replace(long, 'long')); };
  const {states} = await run(c.ctx, [issue(1), issue(2)], [noHistory, noHistory], {clean, commit: (i) => (i.shortId === 'ACME-API-1' ? COMMIT : SHA('b'))});
  assert.deepStrictEqual(asked.map((a) => a.slice().sort()), [['build', 'deploy one', 'deploy two', 'e2e', 'lint', long]], 'one batch, each name once and whole');
  // two names masked to one text count as one, in the list and in how many more
  assert.deepStrictEqual(states, [{state: 'failed', repo: REPO, commit: COMMIT, jobs: ['deploy <secret>', 'long', 'build'], more: 1, runsFailed: 1},
    {state: 'failed', repo: REPO, commit: SHA('b'), jobs: ['build', 'e2e'], more: 0, runsFailed: 1}]);
});

test('a name the cleaning withholds is not listed; a batch that fails, or answers outside its shape, lists none; never a name as GitHub gave it', async () => {
  const rows = {runs: () => ({runs: [runOf('failure')]}), jobs: () => jobsOf([job('build'), job('lint')])};
  const failed = (jobs) => ({state: 'failed', repo: REPO, commit: COMMIT, jobs, more: 0, runsFailed: 1});
  assert.deepStrictEqual((await one(rows, {clean: async () => [PH, 'lint']})).state, failed(['lint']));
  for (const clean of [async () => [PH, PH], async () => { throw new Error('late'); }, () => { throw new Error('at once'); }, async () => ['build'], async () => null, async () => ['build', 7]]) {
    assert.deepStrictEqual((await one(rows, {clean})).state, failed([]));
  }
  // no failed job: no cleaning call
  let calls = 0;
  await one({runs: () => ({runs: [runOf('success')]})}, {clean: async (n) => { calls++; return n; }});
  assert.strictEqual(calls, 0);
  await assert.rejects(one(rows, {clean: null}), TypeError, 'no cleaning given: refused, never uncleaned');
});

test('a name left out is counted among the further ones when the line lists as many as it can', async () => {
  const rows = (names) => ({runs: () => ({runs: [runOf('failure')]}), jobs: () => jobsOf(names.map((n) => job(n)))});
  const clean = async (names) => names.map((n) => (n.startsWith('withheld') ? PH : n === 'emptied' ? '' : n));
  const {state} = await one(rows(['a', 'withheld 1', 'b', 'c', 'withheld 2', 'emptied', 'd']), {clean});
  assert.deepStrictEqual([state.jobs, state.more], [['a', 'b', 'c'], 4]);
  // (the line can say "and n more" only after three names)
  const few = await one(rows(['a', 'withheld 1', 'b']), {clean});
  assert.deepStrictEqual([few.state.jobs, few.state.more], [['a', 'b'], 0]);
});

test('at most NAMES_CLEANED names an issue are cleaned, so one issue with very many failed jobs doesn\'t take the time of the others\' names; the rest are counted', async () => {
  const many = Array.from({length: 1000}, (_, i) => job(`test ${i}`));
  const runs = [runOf('failure'), runOf('failure', SHA('b'))];
  const c = ctxOf({runs: () => ({runs}), jobs: ({runId}) => jobsOf(runId === runs[0].runId ? many : [job('build')])});
  let asked = null;
  const clean = async (names) => { asked = names.length; return names; };
  const {states} = await run(c.ctx, [issue(1), issue(2)], [noHistory, noHistory], {clean, commit: (i) => (i.shortId === 'ACME-API-1' ? COMMIT : SHA('b'))});
  assert.ok(NAMES_CLEANED <= 200);
  assert.strictEqual(asked, NAMES_CLEANED + 1);
  assert.deepStrictEqual(states.map((s) => [s.jobs, s.more]), [[['test 0', 'test 1', 'test 2'], 997], [['build'], 0]]);
});

test('an issue whose first names come down to fewer than the line lists has its next ones cleaned too; the names already cleaned stay when a later batch fails', async () => {
  const names = [...Array.from({length: 450}, (_, i) => `deploy ${i}`), 'build', 'lint', 'e2e', 'docs'];
  const rows = {runs: () => ({runs: [runOf('failure')]}), jobs: () => jobsOf(names.map((n) => job(n)))};
  const masked = (list) => list.map((n) => (n.startsWith('deploy') ? 'deploy <secret>' : n));
  const sizes = [];
  const {state} = await one(rows, {clean: async (list) => { sizes.push(list.length); return masked(list); }});
  assert.deepStrictEqual(sizes, [NAMES_CLEANED, NAMES_CLEANED, names.length - 2 * NAMES_CLEANED]);
  assert.deepStrictEqual([state.jobs, state.more], [['deploy <secret>', 'build', 'lint'], 2]);
  // a name an earlier batch withheld stays withheld, and a failed batch is the last
  let calls = 0;
  const late = await one(rows, {clean: async (list) => { calls++; if (calls === 2) throw new Error('late'); return masked(list); }});
  assert.deepStrictEqual([calls, late.state.jobs, late.state.more], [2, ['deploy <secret>'], 0]);
});
