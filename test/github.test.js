'use strict';
// lib/github.js: which repository each Sentry project's code is in, and each issue's GitHub state, on a ctx whose
// fileCommits answers come from the row.
const test = require('node:test');
const assert = require('node:assert');
const {githubPhase, reposOf, pathOf, askedAs, runWide, FILE_COMMITS, RESERVE_MS} = require('../lib/github');
const {PH} = require('../lib/batch');

const T0 = Date.parse('2026-12-01T12:00:00Z');
const SHA = (n) => String(n).repeat(40).slice(0, 40);
const commit = (n, login = 'jdoe') => ({sha: SHA(n), date: '2026-11-20T10:00:00Z', authorLogin: login});
const issue = (n, over = {}) => ({shortId: `ACME-API-${n}`, project: 'acme-api', firstSeen: '2026-11-30T10:00:00Z',
  frames: [{file: 'lib/db.js', function: 'q', line: 1}], ...over});
const given = (text) => require('../lib/repo-setting').repoAndFolder(text);

// a ctx whose fileCommits answers `answer(args)`: an answer, or an Error to throw. `log` holds each call's args.
function ctxOf(answer, {githubRepos} = {}) {
  const log = [];
  let running = 0;
  let most = 0;
  const ctx = {
    settings: githubRepos === undefined ? {} : {githubRepos},
    async call(address, args) {
      assert.strictEqual(address, FILE_COMMITS);
      log.push(args);
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setImmediate(r));
      running--;
      const a = await answer(args);
      if (a instanceof Error) throw a;
      return {output: a};
    }
  };
  return {ctx, log, most: () => most};
}
const refusal = (code) => Object.assign(new Error(code), {code});
// kept: the files the chain left as they were; every frame's file unless the row says otherwise
const everyFile = (i) => new Map(i.frames.map((f) => [f.file, f.file]));
// a timer the row fires: `fire()` makes the step's cutoff reached; `at` is the time it was set for
function timerOf() {
  const t = {at: null, cancelled: false};
  let resolve;
  const reached = new Promise((r) => { resolve = r; });
  t.timer = (at) => { t.at = at; return {reached, cancel: () => { t.cancelled = true; }}; };
  t.fire = () => resolve();
  return t;
}
const run = (ctx, issues, {projects = ['acme-api'], settingValue, givenText, notAfter = T0 + 37000, clock = () => T0, kept = everyFile,
  timer = timerOf().timer} = {}) =>
  githubPhase(ctx, issues, {projects, settingValue, given: givenText === undefined ? null : given(givenText), notAfter, clock, timer, kept});

test('the repository of each project: the setting\'s entry, or the one given when exactly one project has none', () => {
  const g = given('acme-example/api:src');
  let r = reposOf(['acme-api', 'web'], 'web=acme-example/web', g);
  assert.deepStrictEqual([...r.byProject], [['acme-api', {repo: 'acme-example/api', prefix: 'src', source: 'given', givenNotUsed: false}],
    ['web', {repo: 'acme-example/web', prefix: null, source: 'setting', givenNotUsed: false}]]);
  assert.strictEqual(r.givenUnused, false);
  // every project in the setting: the one given is used for none, and an entry of another repository says so
  r = reposOf(['acme-api', 'web'], 'acme-api=Acme-Example/API;web=acme-example/web', g);
  assert.deepStrictEqual([...r.byProject].map(([p, e]) => [p, e.source, e.givenNotUsed]), [['acme-api', 'setting', false], ['web', 'setting', true]]);
  assert.strictEqual(r.givenUnused, false);
  // two projects with no entry: neither gets one, and the run says so once
  r = reposOf(['acme-api', 'web'], undefined, g);
  assert.deepStrictEqual([...r.byProject], []);
  assert.strictEqual(r.givenUnused, true);
  // a setting it can't read is used for nothing, and neither is the one given
  r = reposOf(['acme-api'], 'acme-api=acme-example', g);
  assert.strictEqual(r.unreadable, true);
  assert.strictEqual(r.givenUnused, false);
});

test('the path asked: the folder, then the frame\'s text with its scheme and a leading "./" taken off; one fileCommits wouldn\'t take isn\'t asked', () => {
  assert.strictEqual(pathOf(null, 'app:///lib/db.js'), 'lib/db.js');
  assert.strictEqual(pathOf('src', 'webpack:///./App.js'), 'src/App.js');
  assert.strictEqual(pathOf('src', './b.js'), 'src/b.js');
  assert.strictEqual(pathOf(null, '/srv/a.js'), null);
  assert.strictEqual(pathOf(null, '../a.js'), null);
  assert.strictEqual(pathOf('src', 'x'.repeat(509)), null);
});

test('each file\'s newest commit at or before when the issue was first seen, in the year up to then; the file is the frame\'s own text', async () => {
  const frames = [{file: 'app:///lib/db.js'}, {file: './lib/pool.js'}, {file: 'lib/none.js'}];
  const {ctx, log} = ctxOf((a) => ({commits: a.path === 'lib/none.js' ? [] : [commit(a.path === 'lib/db.js' ? 1 : 2), commit(3)], more: false}));
  const r = await run(ctx, [issue(1, {frames, firstSeen: '2026-11-30T10:00:00.123456Z'})], {settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(r.states, [{state: 'ok', repo: 'acme-example/api', source: 'setting', givenNotUsed: false,
    files: [{file: 'app:///lib/db.js', sha: SHA(1), date: '2026-11-20T10:00:00Z', by: 'jdoe'},
      {file: './lib/pool.js', sha: SHA(2), date: '2026-11-20T10:00:00Z', by: 'jdoe'}]}]);
  // (firstSeen's microseconds are cut to the milliseconds fileCommits takes)
  assert.deepStrictEqual(log.map((a) => [a.repo, a.path, a.since, a.until]), ['lib/db.js', 'lib/pool.js', 'lib/none.js']
    .map((p) => ['acme-example/api', p, '2025-11-30T10:00:00.123Z', '2026-11-30T10:00:00.123Z']));
  assert.deepStrictEqual(r.lines, {off: false, unreadable: false, givenUnused: false});
});

test('a commit at the time the issue was first seen is taken; one a second later is an answer outside the window', async () => {
  const at = (date) => ctxOf(() => ({commits: [{...commit(1), date}], more: false})).ctx;
  const ok = await run(at('2026-11-30T10:00:00Z'), [issue(1)], {settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(ok.states, [{state: 'ok', repo: 'acme-example/api', source: 'setting', givenNotUsed: false,
    files: [{file: 'lib/db.js', sha: SHA(1), date: '2026-11-30T10:00:00Z', by: 'jdoe'}]}]);
  const late = await run(at('2026-11-30T10:00:01Z'), [issue(1)], {settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(late.states, [{state: 'unread', repo: 'acme-example/api', source: 'setting', givenNotUsed: false}]);
});

test('a repository given for the run names no author; one with no commit for any file has no history', async () => {
  const {ctx} = ctxOf((a) => ({commits: a.path === 'lib/db.js' ? [commit(1)] : [], more: false}));
  const r = await run(ctx, [issue(1), issue(2, {frames: [{file: 'lib/other.js'}]})], {givenText: 'acme-example/api'});
  assert.deepStrictEqual(r.states, [
    {state: 'ok', repo: 'acme-example/api', source: 'given', givenNotUsed: false, files: [{file: 'lib/db.js', sha: SHA(1), date: '2026-11-20T10:00:00Z', by: null}]},
    {state: 'noHistory', repo: 'acme-example/api', source: 'given', givenNotUsed: false}]);
});

test('any file that can\'t be read makes the issue\'s history unread, never a list with a file left out', async () => {
  const frames = [{file: 'lib/db.js'}, {file: 'lib/pool.js'}];
  for (const bad of [refusal('REMOTE_FAILED'), {commits: [{sha: 'x', date: '2026-11-20T10:00:00Z', authorLogin: null}]}, {nope: true}]) {
    const {ctx} = ctxOf((a) => (a.path === 'lib/pool.js' ? bad : {commits: [commit(1)], more: false}));
    const r = await run(ctx, [issue(1, {frames})], {settingValue: 'acme-api=acme-example/api'});
    assert.deepStrictEqual(r.states, [{state: 'unread', repo: 'acme-example/api', source: 'setting', givenNotUsed: false}]);
    assert.strictEqual(r.lines.off, false);
  }
});

test('a file not asked and an asked file with no commit: the issue\'s history is unread, never none', async () => {
  const {ctx, log} = ctxOf(() => ({commits: [], more: false}));
  const r = await run(ctx, [issue(1, {frames: [{file: '/srv/a.js'}, {file: 'lib/db.js'}]})], {settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(log.map((a) => a.path), ['lib/db.js']);
  assert.deepStrictEqual(r.states, [{state: 'unread', repo: 'acme-example/api', source: 'setting', givenNotUsed: false}]);
});

test('a file not asked and an asked file with a commit: only the file with its commit is listed', async () => {
  const {ctx} = ctxOf(() => ({commits: [commit(1)], more: false}));
  const r = await run(ctx, [issue(1, {frames: [{file: '/srv/a.js'}, {file: 'lib/db.js'}]})], {settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(r.states, [{state: 'ok', repo: 'acme-example/api', source: 'setting', givenNotUsed: false,
    files: [{file: 'lib/db.js', sha: SHA(1), date: '2026-11-20T10:00:00Z', by: 'jdoe'}]}]);
});

test('a file the cleaning chain changed is not asked, and counts as not read', async () => {
  const frames = [{file: 'lib/init.py'}, {file: 'lib/db.js'}];
  const kept = () => new Map([['lib/db.js', 'lib/db.js']]);
  let {ctx, log} = ctxOf(() => ({commits: [], more: false}));
  let r = await run(ctx, [issue(1, {frames})], {settingValue: 'acme-api=acme-example/api', kept});
  assert.deepStrictEqual(log.map((a) => a.path), ['lib/db.js']);
  assert.strictEqual(r.states[0].state, 'unread');
  ({ctx, log} = ctxOf(() => ({commits: [commit(1)], more: false})));
  r = await run(ctx, [issue(1, {frames})], {settingValue: 'acme-api=acme-example/api', kept: () => new Map()});
  assert.deepStrictEqual(log, []);
  assert.strictEqual(r.states[0].state, 'unread');
});

test('a file is asked by its own text only when the chain\'s text is plain()\'s of it and differs in marks alone', () => {
  // a name only plain()'s mark rule changed: asked as itself
  assert.strictEqual(askedAs('lib/__init__.py', 'lib/init.py'), 'lib/__init__.py');
  assert.strictEqual(askedAs('app:///lib/__init__.py', 'lib/init.py'), 'app:///lib/__init__.py');
  assert.strictEqual(askedAs('lib/db.js', 'lib/db.js'), 'lib/db.js');
  // a file redact masked (a token shape, built here): not asked
  const token = ['ghp', 'x'.repeat(36)].join('_');
  assert.strictEqual(askedAs(`lib/${token}.js`, 'lib/<githubToken>.js'), null);
  // the placeholder of a chain that failed or ran late: not asked
  assert.strictEqual(askedAs('lib/db.js', PH), null);
  // a link plain() removed whole, whatever log-clean took out of it first: not asked
  assert.strictEqual(askedAs(`https://cdn.example.invalid/x.js?k=${token}`, '[link removed]'), null);
  // a line log-clean changed beyond marks: not asked
  assert.strictEqual(askedAs('2026-11-30T10:00:00.000Z lib/db.js', 'lib/db.js'), null);
  assert.strictEqual(askedAs(undefined, 'lib/db.js'), null);
});

test('a file asked by its own text: the path is that text\'s, and the commit is for the file as assemble gets it', async () => {
  const {ctx, log} = ctxOf(() => ({commits: [commit(1)], more: false}));
  const r = await run(ctx, [issue(1, {frames: [{file: 'lib/init.py'}]})], {settingValue: 'acme-api=acme-example/api',
    kept: () => new Map([['lib/init.py', 'lib/__init__.py']])});
  assert.deepStrictEqual(log.map((a) => a.path), ['lib/__init__.py']);
  assert.deepStrictEqual(r.states[0].files.map((f) => f.file), ['lib/init.py']);
});

test('a commit dated outside the window asked, or with a login GitHub wouldn\'t give, makes the history unread', async () => {
  for (const bad of [{...commit(1), date: '2026-11-30T10:00:01Z'}, {...commit(1), date: '2024-11-30T10:00:00Z'},
    {...commit(1), date: '2026-11-20T10:00:00+00:00'}, commit(1, 'a b')]) {
    const {ctx} = ctxOf(() => ({commits: [bad], more: false}));
    const r = await run(ctx, [issue(1)], {settingValue: 'acme-api=acme-example/api'});
    assert.strictEqual(r.states[0].state, 'unread', JSON.stringify(bad));
  }
});

test('at or past the step\'s cutoff (the run\'s, less the writes\' reserve), no call starts and the issue\'s history is unread', async () => {
  for (const now of [T0 + 37000 - RESERVE_MS, T0 + 37001]) {
    const {ctx, log} = ctxOf(() => ({commits: [commit(1)], more: false}));
    const t = timerOf();
    const r = await run(ctx, [issue(1)], {settingValue: 'acme-api=acme-example/api', clock: () => now, timer: t.timer});
    assert.deepStrictEqual(log, []);
    assert.strictEqual(r.states[0].state, 'unread');
    assert.strictEqual(t.at, T0 + 37000 - RESERVE_MS);
    assert.strictEqual(t.cancelled, true);
  }
});

test('a call started before the step\'s cutoff and not answered by it: its issue is unread, and a later answer changes nothing', async () => {
  for (const later of [{commits: [commit(1)], more: false}, refusal('REMOTE_CREDENTIAL_MISSING')]) {
    let answer;
    const {ctx, log} = ctxOf((a) => (a.path === 'lib/db.js' ? new Promise((r) => { answer = r; }) : {commits: [commit(2)], more: false}));
    const t = timerOf();
    const pending = run(ctx, [issue(1), issue(2, {frames: [{file: 'lib/pool.js'}]})], {settingValue: 'acme-api=acme-example/api', timer: t.timer});
    while (answer === undefined || log.length < 2) await new Promise((r) => setImmediate(r));
    t.fire();
    const r = await pending;
    answer(later instanceof Error ? Promise.reject(later) : later);
    await new Promise((r2) => setImmediate(r2));
    assert.deepStrictEqual(r.states.map((x) => x.state), ['unread', 'ok']);
    assert.strictEqual(r.lines.off, false);
  }
});

test('with no GitHub token, every issue\'s state is off, and the run says it once', async () => {
  const {ctx} = ctxOf(() => refusal('REMOTE_CREDENTIAL_MISSING'));
  const r = await run(ctx, [issue(1), issue(2, {project: 'web'}), issue(3, {frames: []})],
    {projects: ['acme-api', 'web'], settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(r.states, [{state: 'off'}, {state: 'off'}, {state: 'off'}]);
  assert.deepStrictEqual(r.lines, {off: true, unreadable: false, givenUnused: false});
});

test('no GitHub key allowed for the run\'s calls, and no commit read: every issue\'s state is notAllowed, and no line says no token', async () => {
  const {ctx} = ctxOf(() => refusal('REMOTE_CREDENTIAL_NOT_ALLOWED'));
  const r = await run(ctx, [issue(1), issue(2, {project: 'web'}), issue(3, {frames: []})],
    {projects: ['acme-api', 'web'], settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(r.states, [{state: 'notAllowed'}, {state: 'notAllowed'}, {state: 'notAllowed'}]);
  assert.deepStrictEqual(r.lines, {off: false, unreadable: false, givenUnused: false});
  assert.strictEqual(r.commitsRead, false);
});

test('a key not allowed for some calls after a commit was read: the commits are kept, and the refused file\'s issue is unread', async () => {
  const {ctx} = ctxOf((a) => (a.path === 'lib/pool.js' ? refusal('REMOTE_CREDENTIAL_NOT_ALLOWED') : {commits: [commit(1)], more: false}));
  const r = await run(ctx, [issue(1), issue(2, {frames: [{file: 'lib/pool.js'}]})], {settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(r.states.map((x) => x.state), ['ok', 'unread']);
  assert.strictEqual(r.commitsRead, true);
  assert.strictEqual(r.lines.off, false);
});

test('no token and no key allowed in one run: no token is said, as off', async () => {
  const {ctx} = ctxOf((a) => refusal(a.path === 'lib/pool.js' ? 'REMOTE_CREDENTIAL_NOT_ALLOWED' : 'REMOTE_CREDENTIAL_MISSING'));
  const r = await run(ctx, [issue(1), issue(2, {frames: [{file: 'lib/pool.js'}]})], {settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(r.states, [{state: 'off'}, {state: 'off'}]);
  assert.strictEqual(r.lines.off, true);
});

test('runWide: a key not allowed on a CI call makes the run notAllowed only when no GitHub call answered; no token on either side makes it off', () => {
  const g = (states, commitsRead) => ({states, lines: {off: false, unreadable: false, givenUnused: false}, commitsRead});
  const c = (states, more = {}) => ({states, off: false, notAllowed: false, ...more});
  const unread = {state: 'unread', repo: 'acme-example/api', commit: SHA(1)};
  const noFiles = [{state: 'noFiles'}, {state: 'noFiles'}];
  let r = runWide(g(noFiles, false), c([unread, unread], {notAllowed: true}));
  assert.deepStrictEqual([r.github.states, r.ci], [[{state: 'notAllowed'}, {state: 'notAllowed'}], [{state: 'notAllowed'}, {state: 'notAllowed'}]]);
  assert.strictEqual(r.github.lines.off, false);
  const ok = {state: 'ok', repo: 'acme-example/api', source: 'setting', givenNotUsed: false, files: []};
  r = runWide(g([ok, {state: 'noFiles'}], true), c([unread, unread], {notAllowed: true}));
  assert.deepStrictEqual([r.github.states.map((x) => x.state), r.ci], [['ok', 'noFiles'], [unread, unread]]);
  // (a CI read that answered is kept too: its issue shows what it found, the refused one is unread)
  const ran = {state: 'failed', repo: 'acme-example/api', commit: SHA(3), jobs: ['build'], more: 0, runsFailed: 1};
  r = runWide(g(noFiles, false), c([ran, unread], {notAllowed: true, ciRead: true}));
  assert.deepStrictEqual([r.github.states, r.ci], [noFiles, [ran, unread]]);
  r = runWide(g(noFiles, false), c([{state: 'off'}, {state: 'off'}], {off: true}));
  assert.deepStrictEqual([r.github.states, r.github.lines.off], [[{state: 'off'}, {state: 'off'}], true]);
  r = runWide(g(noFiles, false), c([unread, unread]));
  assert.deepStrictEqual([r.github.states, r.ci], [noFiles, [unread, unread]]);
});

test('no repository set, and no GitHub key allowed: no GitHub call is made, the issue says only that no repository is set, and no line says a key or a token', async () => {
  const {assemble} = require('@countinghouse/ch-step-issue-report/lib/issue-report');
  const {ciPhase} = require('../lib/ci');
  const {ctx, log} = ctxOf(() => refusal('REMOTE_CREDENTIAL_NOT_ALLOWED'));
  const issues = [issue(1, {frames: [{file: 'lib/db.js', function: null, line: null}]})];
  const github = await run(ctx, issues);
  const r = runWide(github, await ciPhase(ctx, issues, github.states, {projects: ['acme-api'], settingValue: undefined, given: null,
    notAfter: T0 + 37000, clock: () => T0, timer: timerOf().timer, clean: async (names) => names}));
  assert.deepStrictEqual(log, []);
  assert.deepStrictEqual([r.github.states, r.ci], [[{state: 'noRepo', why: 'unset'}], [{state: 'noRepo'}]]);
  const out = assemble({org: 'acme-example', window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'},
    coverage: {issuesListed: 1, calls: 1, deadlineHit: false, notChecked: []},
    issues: [{...issues[0], title: 't', culprit: null, level: 'error', count: 1, users: 1, lastSeen: '2026-12-01T10:00:00Z', assignedTo: null,
      linear: {match: null, possibleMatch: null}, github: r.github.states[0], ci: r.ci[0]}]}).output;
  const said = out.issues[0].draft.body.split('\n').filter((l) => /GitHub|commit|\bCI\b/i.test(l));
  assert.deepStrictEqual(said, ['No commit could be checked (no GitHub repository is set for this Sentry project).']);
  assert.ok(!/GitHub|commit/i.test(out.summary), out.summary);
});

test('a key not allowed on a CI call after a commit was read: the draft shows the commit, and no line says no commit was checked', () => {
  const {assemble} = require('@countinghouse/ch-step-issue-report/lib/issue-report');
  const ok = {state: 'ok', repo: 'acme-example/api', source: 'setting', givenNotUsed: false, files: [{file: 'lib/db.js', sha: SHA(1), date: '2026-11-20T10:00:00.000Z', by: 'jdoe'}]};
  const unread = {state: 'unread', repo: 'acme-example/api', commit: SHA(2)};
  const r = runWide({states: [ok], lines: {off: false, unreadable: false, givenUnused: false}, commitsRead: true}, {states: [unread], off: false, notAllowed: true});
  const out = assemble({org: 'acme-example', window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'},
    coverage: {issuesListed: 1, calls: 1, deadlineHit: false, notChecked: []},
    issues: [{...issue(1, {frames: [{file: 'lib/db.js', function: null, line: null}]}), title: 't', culprit: null, level: 'error', count: 1, users: 1,
      lastSeen: '2026-12-01T10:00:00Z', assignedTo: null, linear: {match: null, possibleMatch: null}, github: r.github.states[0], ci: r.ci[0]}]}).output;
  assert.ok(out != null && out.issues.length === 1, JSON.stringify(out && out.coverage));
  const body = out.issues[0].draft.body;
  assert.ok(body.includes('The last commit on the default branch to change `lib/db.js`, a file in the stack trace shown, dated no later than when this issue was first seen: 1111111 by jdoe, on 2026-11-20 ('), body);
  assert.ok(!body.includes('No commit was checked') && !out.summary.includes('No commit was checked'), body);
});

test('no repository, no file in its frames, only paths fileCommits wouldn\'t take, or a setting it can\'t read: no call, and the state says which', async () => {
  const {ctx, log} = ctxOf(() => ({commits: [commit(1)], more: false}));
  let r = await run(ctx, [issue(1, {project: 'web'}), issue(2, {frames: []}), issue(3, {frames: [{file: 'https://cdn.example.invalid/x.js'}]})],
    {projects: ['acme-api', 'web'], settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(r.states.map((s) => s.state === 'noRepo' ? `noRepo ${s.why}` : s.state), ['noRepo unset', 'noFiles', 'unread']);
  r = await run(ctx, [issue(1)], {settingValue: 'acme-api=acme-example/api;acme-api=acme-example/web', givenText: 'acme-example/api'});
  assert.deepStrictEqual(r.states, [{state: 'noRepo', why: 'unreadable'}]);
  assert.deepStrictEqual(r.lines, {off: false, unreadable: true, givenUnused: false});
  assert.deepStrictEqual(log, []);
});

test('an issue whose draft shows GitHub lines is asked before one that gets a comment, and states stay in order', async () => {
  const {ctx, log} = ctxOf(() => ({commits: [commit(1)], more: false}));
  const comment = issue(1, {frames: [{file: 'a.js'}, {file: 'b.js'}, {file: 'c.js'}], linear: {match: {id: 'ENG-1', open: true}, possibleMatch: null}});
  const created = issue(2, {frames: [{file: 'd.js'}], linear: {match: null, possibleMatch: null}});
  const r = await run(ctx, [comment, created], {settingValue: 'acme-api=acme-example/api'});
  assert.deepStrictEqual(log.map((a) => a.path), ['d.js', 'a.js', 'b.js', 'c.js']);
  assert.deepStrictEqual(r.states.map((x) => [x.state, x.files.map((f) => f.file)]), [['ok', ['a.js', 'b.js', 'c.js']], ['ok', ['d.js']]]);
});

test('at most three calls at a time', async () => {
  const frames = [{file: 'a.js'}, {file: 'b.js'}, {file: 'c.js'}];
  const {ctx, log, most} = ctxOf(() => ({commits: [commit(1)], more: false}));
  await run(ctx, [issue(1, {frames}), issue(2, {frames}), issue(3, {frames})], {settingValue: 'acme-api=acme-example/api'});
  assert.strictEqual(log.length, 9);
  assert.strictEqual(most(), 3);
});
