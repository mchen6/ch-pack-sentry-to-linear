'use strict';
// The read path, on the stand-in with the parts' own handlers: Sentry's issues as recentIssues answers them, every
// free-text field through the cleaning chain, and issue-report's assemble on the chain's output only.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const {makeStandIn} = require('../testing/stand-in');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');
const linearClock = require('@countinghouse/ch-access-linear/lib/clock'); // (the search's cutoff for whole texts)
const {PH} = require('../lib/batch');

const ORG = 'acme-example';
const T0 = Date.parse('2026-12-01T12:00:00Z');
const NOT_AFTER = T0 + 37000;
const ASSEMBLE = 'ch-step-issue-report/issueReportService.assemble';
const result = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
const ownOrg = {slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`};
const item = (n, over = {}) => ({shortId: `ACME-API-${n}`, title: `Fixture error ${n}`, culprit: 'app.handler', firstSeen: '2026-11-30T10:00:00Z',
  lastSeen: '2026-12-01T10:00:00Z', occurrences: 3, usersImpacted: 1, projectSlug: 'acme-api', status: 'unresolved', assignedTo: null, ...over});
const frame = (file, fn, line) => ({filename: file, function: fn, lineNo: line, inApp: true});
// get_issue_details' answer, in the shape ch-access-sentry reads: the issue's own short id and first time, one level tag, the frames
const details = (shortId, frames) => result({issue: {shortId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}], exceptions: [{type: 'Error', value: 'x', stacktrace: {frames}}]}});

// Linear: the team resolves, and every search finds nothing
const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
// Linear's answers in the shapes the probes recorded
const L = require('../testing/linear-answers');
const linear = (tool) => (tool === 'get_team' ? L.getTeamAnswer() : L.listIssuesAnswer([]));

function standIn(items, framesByShortId) {
  const sentry = (tool, args) => {
    if (tool === 'find_organizations') return result({organizations: [ownOrg], hasMore: false, nextCursor: null});
    if (tool === 'search_issues') return result({issues: items});
    return details(args.issueId, framesByShortId[args.issueId] || []);
  };
  return makeStandIn({sentry, linear, clock: () => T0,
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
}
const readPhase = (...a) => require('../lib/read').readPhase(...a);
const input = {projects: ['acme-api'], days: 14, notAfter: NOT_AFTER};

test.before(() => { sentryClock.now = () => T0; linearClock.now = () => T0; });
test.after(() => { sentryClock.now = () => Date.now(); linearClock.now = () => Date.now(); });

// the free-text fields, in the order the read path sends them: per issue its title, culprit and assignee, then each
// frame's file and function (recentIssues gives the frames innermost first)
function remoteFields(s) {
  const answers = (tool) => s.calls.filter((c) => c.remote === 'sentry' && c.tool === tool).map((c) => c.answer.structuredContent);
  const out = [];
  const frames = answers('get_issue_details');
  answers('search_issues')[0].issues.forEach((it, i) => {
    for (const k of ['title', 'culprit', 'assignedTo']) if (typeof it[k] === 'string') out.push(it[k]);
    for (const f of frames[i].event.exceptions[0].stacktrace.frames.slice().reverse()) out.push(f.filename, f.function);
  });
  return out;
}

const ITEMS = [item(1, {title: 'TypeError: cannot read properties of undefined (reading "id")', assignedTo: 'Zoë Dev'}), item(2, {title: 'Fetch failed: https://api.example.invalid/v1/orders', culprit: 'GET /api/orders'})];
const FRAMES = {'ACME-API-1': [frame('src/app.js', 'main', 12), frame('src/orders/list.js', 'loadOrders', 40)], 'ACME-API-2': [frame('src/api.js', 'route', 7)]};

test('every field the chain takes is the one Sentry answered, byte for byte, a frame\'s scheme aside', async () => {
  const s = standIn(ITEMS, FRAMES);
  let taken = null;
  await readPhase(s.ctx, input, {clock: () => T0, chainForTests: async (fields) => { taken = fields; return {texts: fields.map(() => 'x'), withheld: 0, failed: false}; }});
  assert.ok(taken !== null, 'the chain ran');
  assert.deepStrictEqual(taken, remoteFields(s));
  assert.strictEqual(taken.length, 11);
});

test('assemble takes the chain\'s output for every free-text field, and nothing unchained; an assignee the chain changed is left out', async () => {
  const s = standIn(ITEMS, FRAMES);
  const chained = (k) => `chained ${k}`;
  await readPhase(s.ctx, input, {clock: () => T0, chainForTests: async (fields) => ({texts: fields.map((_, k) => chained(k)), withheld: 0, failed: false})});
  const calls = s.calls.filter((c) => c.remote === ASSEMBLE);
  assert.strictEqual(calls.length, 1);
  const sent = [];
  for (const i of calls[0].args.issues) {
    for (const k of ['title', 'culprit', 'assignedTo']) if (i[k] != null) sent.push(i[k]);
    for (const f of i.frames) sent.push(f.file, f.function);
  }
  // (field 2 is the first issue's assignee)
  assert.deepStrictEqual(sent, Array.from({length: 11}, (_, k) => chained(k)).filter((_, k) => k !== 2));
  assert.deepStrictEqual(calls[0].args.issues.map((i) => i.assignedTo), [null, null]);
  // the rest is recentIssues' own: shape-checked values, never chained
  assert.deepStrictEqual(calls[0].args.issues.map((i) => [i.shortId, i.link, i.count, i.level]),
    [['ACME-API-1', `https://${ORG}.sentry.io/issues/ACME-API-1`, 3, 'error'], ['ACME-API-2', `https://${ORG}.sentry.io/issues/ACME-API-2`, 3, 'error']]);
});

test('a joining character inside a word before = never reaches a written field', async () => {
  const J = String.fromCodePoint(0x200d);
  const v = 'Q' + crypto.randomBytes(8).toString('hex') + 'z';
  const s = standIn([item(1, {title: `Error: pass${J}word=${v} in config`, culprit: `to${J}ken=${v}`})], {'ACME-API-1': [frame('src/app.js', 'main', 1)]});
  const r = await readPhase(s.ctx, input, {clock: () => T0});
  const assembled = s.calls.filter((c) => c.remote === ASSEMBLE);
  assert.strictEqual(assembled.length, 1, 'assemble ran');
  for (const text of [JSON.stringify(assembled[0].args), JSON.stringify(r)]) assert.ok(!text.includes(v.slice(-12)));
});

test('a frame\'s file reaches assemble with its bundler\'s or app\'s scheme taken off before the chain; any other scheme is still removed as a link', async () => {
  const files = ['app:///lib/db.js', 'webpack:///./src/App.js', 'file:///srv/a.js', 'APP:///Main.js', 'https://cdn.example.invalid/x.js'];
  const frames = {'ACME-API-1': files.map((f, k) => frame(f, 'query', k + 1)), 'ACME-API-2': [frame('app:///', 'boot', 3)]};
  let taken = null;
  let takenRaw = null;
  await readPhase(standIn([item(1)], frames).ctx, input, {clock: () => T0,
    chainForTests: async (fields, rawFields) => { taken = fields; takenRaw = rawFields; return {texts: fields, withheld: 0, failed: false}; }});
  assert.ok(taken !== null, 'the chain ran');
  for (const f of ['lib/db.js', './src/App.js', '/srv/a.js', 'Main.js', 'https://cdn.example.invalid/x.js']) assert.ok(taken.includes(f), `the chain takes ${f}`);
  // and, beside each cut file, the file as Sentry gave it, so the chain's guard reads the whole text
  assert.ok(Array.isArray(takenRaw) && takenRaw.length === taken.length, 'the chain takes one raw text per field');
  for (const [cut, given] of [['lib/db.js', files[0]], ['./src/App.js', files[1]], ['/srv/a.js', files[2]], ['Main.js', files[3]], ['https://cdn.example.invalid/x.js', files[4]]]) {
    assert.strictEqual(takenRaw[taken.indexOf(cut)], given, `beside ${cut}, ${given}`);
  }
  for (const f of files.slice(0, 4)) assert.ok(!taken.includes(f), `the chain never takes ${f}`);
  const s = standIn([item(1), item(2)], frames);
  await readPhase(s.ctx, input, {clock: () => T0});
  const assembled = s.calls.filter((c) => c.remote === ASSEMBLE);
  assert.strictEqual(assembled.length, 1, 'assemble ran');
  // recentIssues gives the frames innermost first, so in the reverse of Sentry's order
  assert.deepStrictEqual(assembled[0].args.issues[0].frames.map((f) => f.file),
    ['[link removed]', 'Main.js', '/srv/a.js', './src/App.js', 'lib/db.js']);
  // a scheme alone leaves an empty file: assemble keeps no frame for it, as it does for Sentry's own text
  assert.deepStrictEqual(assembled[0].args.issues[1].frames.map((f) => f.file), ['']);
});

test('a chain past the cutoff leaves the placeholder in every field, never the text read', async () => {
  const s = standIn(ITEMS, FRAMES);
  const r = await readPhase(s.ctx, input, {clock: () => NOT_AFTER + 1});
  const issues = r.sentry.issues;
  assert.strictEqual(issues.length, 2);
  for (const i of issues) {
    for (const k of ['title', 'culprit', 'assignedTo']) if (i[k] != null) assert.strictEqual(i[k], PH);
    for (const f of i.frames) assert.deepStrictEqual([f.file, f.function], [PH, PH]);
  }
  assert.strictEqual(issues[1].assignedTo, null, 'a field Sentry left empty stays empty');
  // past the cutoff no search is made, so no issue's match is decided and none is sent as an issue
  assert.deepStrictEqual(s.calls.filter((c) => c.remote === ASSEMBLE)[0].args.issues, []);
});

test('a credential right after a frame\'s scheme never shows: its user part is held back with it', async () => {
  const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const token = 'ghp_' + Array.from(crypto.randomBytes(36), (b) => ALNUM[b % 62]).join('');
  const user = 'x-access-token';
  const s = standIn([item(1)], {'ACME-API-1': [frame(['app://', user, ':', token, '@github.invalid/a.js'].join(''), 'clone', 3)]});
  const r = await readPhase(s.ctx, input, {clock: () => T0});
  const assembled = s.calls.filter((c) => c.remote === ASSEMBLE);
  assert.strictEqual(assembled.length, 1, 'assemble ran');
  assert.deepStrictEqual(assembled[0].args.issues[0].frames.map((f) => f.file), [PH]);
  for (const text of [JSON.stringify(assembled[0].args), JSON.stringify(r)]) {
    assert.ok(!text.includes(token.slice(-12)), 'the token never reaches the draft');
    assert.ok(!text.includes(user), 'nor the user part before it');
  }
});

test('each field the chain takes is a suffix of the raw text beside it, for every scheme the cut takes off; a pair that is not is refused', async () => {
  const {cutFields} = require('../lib/read');
  const {makeBatch} = require('../lib/batch');
  const {partsOf} = require('../lib/parts');
  const {plain} = require('../lib/plain');
  for (const scheme of ['app:///', 'app://', 'webpack:///', 'webpack://', 'webpack-internal:///', 'webpack-internal://', 'native:///', 'native://', 'file:///', 'file://', 'APP:///', '']) {
    const issues = [{title: 'Fixture error', culprit: 'app.handler', frames: [{file: `${scheme}lib/a.js`, function: 'main'}]}];
    const {slots, fields, rawFields} = cutFields(issues);
    assert.strictEqual(fields.length, slots.length);
    assert.strictEqual(rawFields.length, fields.length);
    fields.forEach((f, k) => assert.ok(rawFields[k].endsWith(f), `${scheme}: field ${k} is a suffix of its raw text`));
    assert.strictEqual(issues[0].frames[0].file, scheme === 'file:///' ? '/lib/a.js' : 'lib/a.js', `${scheme}: the frame's file is cut in place`);
    assert.strictEqual(rawFields[fields.indexOf(issues[0].frames[0].file)], `${scheme}lib/a.js`, `${scheme}: its raw text is the file as given`);
  }
  // one frame object listed twice (in one issue, and in a second): cut once, its raw text the file as given at every slot
  const shared = {file: 'app:///app:///lib/a.js', function: 'main'};
  const twice = cutFields([{frames: [shared, shared]}, {frames: [shared]}]);
  assert.strictEqual(shared.file, 'app:///lib/a.js', 'a frame listed twice is cut once');
  twice.slots.forEach(([h, k], n) => { if (k === 'file') assert.strictEqual(twice.rawFields[n], 'app:///app:///lib/a.js', `slot ${n}: the file as given`); });
  const run = makeBatch({...partsOf(standIn([], {}).ctx, {notAfter: NOT_AFTER, clock: () => T0}), plain});
  await assert.rejects(run(['lib/a.js'], ['lib/a.js.map']), {name: 'TypeError', message: 'run: each field is a suffix of its raw text'});
});

test('a GitHub call that never answers leaves the other issues\' failed jobs named: the names are cleaned in time kept for it, before the write phase\'s', async () => {
  const {LIST_RUNS, FAILED_JOBS} = require('../lib/ci');
  const {FILE_COMMITS, RESERVE_MS} = require('../lib/github');
  const SHA = [1, 2].map((n) => String(n).repeat(40));
  const s = standIn([item(1), item(2)], {});
  let now = T0;
  const ctx = Object.create(s.ctx, {settings: {value: {...s.ctx.settings, githubRepos: 'acme-api=acme-example/api'}}, call: {value: async (address, args) => {
    if (address === FILE_COMMITS) return {output: {commits: [], more: false}};
    if (address === LIST_RUNS) return {output: {runs: SHA.map((commit, k) => ({runId: String(k + 1), conclusion: 'failure', commit}))}};
    if (address === FAILED_JOBS) return args.runId === '1' ? {output: {jobs: [{name: 'build'}]}} : new Promise(() => {});
    const r = await s.ctx.call(address, args);
    if (address !== 'ch-access-sentry/sentryService.recentIssues') return r;
    return {...r, output: {...r.output, issues: r.output.issues.map((i, k) => ({...i, releaseCommit: SHA[k]}))}};
  }}});
  // (the cutoff comes once everything that answers has: the clock then stands at it)
  const timer = (at) => {
    let id;
    return {reached: new Promise((resolve) => { id = setTimeout(() => { now = Math.max(now, at); resolve(); }, 50); }), cancel: () => clearTimeout(id)};
  };
  const {report} = await readPhase(ctx, input, {clock: () => now, timer});
  assert.deepStrictEqual(report.issues.map((i) => [i.ci.state, i.ci.jobs]), [['failed', ['build']], ['unread', undefined]]);
  assert.ok(now < NOT_AFTER - RESERVE_MS, 'the write phase\'s time is left whole');
});

test('a part that fails on the failed jobs\' names is not called again for them: no name is listed', async () => {
  const {LIST_RUNS, FAILED_JOBS} = require('../lib/ci');
  const {FILE_COMMITS} = require('../lib/github');
  const SHA = '1'.repeat(40);
  const s = standIn([item(1)], {});
  let refused = 0;
  const ctx = Object.create(s.ctx, {settings: {value: {...s.ctx.settings, githubRepos: 'acme-api=acme-example/api'}}, call: {value: async (address, args) => {
    if (address === FILE_COMMITS) return {output: {commits: [], more: false}};
    if (address === LIST_RUNS) return {output: {runs: [{runId: '1', conclusion: 'failure', commit: SHA}]}};
    if (address === FAILED_JOBS) return {output: {jobs: Array.from({length: 500}, (_, i) => ({name: `job-${i}`}))}};
    // (the first batch of names fails; a later one would be cleaned)
    if (JSON.stringify(args).includes('job-') && refused++ === 0) throw new Error('late');
    const r = await s.ctx.call(address, args);
    if (address !== 'ch-access-sentry/sentryService.recentIssues') return r;
    return {...r, output: {...r.output, issues: r.output.issues.map((i) => ({...i, releaseCommit: SHA}))}};
  }}});
  const {report} = await readPhase(ctx, input, {clock: () => T0});
  const {state, jobs, more} = report.issues[0].ci;
  assert.deepStrictEqual([refused, state, jobs, more], [1, 'failed', [], 0]);
});

// A clock that moves only when nothing else is left to do: later(ms, value) answers once the clock has moved that far,
// the earliest first, and a timer on it is reached when it passes its time. It never moves while a call given to
// work() is open: a part's own work takes no time on it, however many turns. -> {now, later, timer, work, run(promise)}
function movedClock() {
  let t = T0;
  let working = 0;
  const waiting = [];
  const at = (when, value) => new Promise((resolve) => waiting.push({when, resolve: () => resolve(value)}));
  const timer = (when) => {
    const w = {when, resolve: null};
    const reached = new Promise((resolve) => { w.resolve = resolve; });
    waiting.push(w);
    return {reached, cancel: () => { if (waiting.includes(w)) waiting.splice(waiting.indexOf(w), 1); }};
  };
  const run = async (promise) => {
    let over = false;
    const ended = promise.finally(() => { over = true; });
    ended.catch(() => {});
    for (;;) {
      // (a few turns more, for what follows an answer within this process)
      for (let n = 0; (n < 20 || working > 0) && !over; n = working > 0 ? 0 : n + 1) await new Promise((resolve) => setImmediate(resolve));
      if (over) return ended;
      assert.ok(waiting.length > 0, 'nothing is left to wait for');
      waiting.sort((a, b) => a.when - b.when);
      const w = waiting.shift();
      t = Math.max(t, w.when);
      w.resolve();
    }
  };
  const work = async (fn) => { working++; try { return await fn(); } finally { working--; } };
  // what is still waiting is let go on to its end
  const drain = async () => {
    const idle = new Promise((resolve) => { const look = () => (waiting.length === 0 && working === 0 ? resolve() : setImmediate(look)); look(); });
    await run(idle);
  };
  return {now: () => t, later: (ms, value) => at(t + ms, value), timer, work, run, drain};
}

// the parts' actions that call a remote
const REMOTE = new Set(['ch-access-sentry/sentryService.recentIssues', 'ch-access-linear/linearService.team', 'ch-access-linear/linearService.search']);

// A run of readPhase on a moved clock: each details call takes `details` ms, any other call to a remote half a second.
// fileCommits(args, later) answers GitHub's. -> {report, at: [[what, start, end] of each call, in s from the start], end}
// searchThrows(query): that search's call throws (onThrow gets the time); the calls still open then go on to their end.
async function timedRead(items, {details: ms, fileCommits, linear: answers = linear, searchThrows = () => false, onThrow}) {
  const {FILE_COMMITS} = require('../lib/github');
  const c = movedClock();
  const at = [];
  const timed = (what, wait, fn) => async (tool, args) => {
    const row = [what(tool, args), (c.now() - T0) / 1000, null];
    at.push(row);
    const answer = await fn(tool, args);
    await c.later(wait(tool));
    row[2] = (c.now() - T0) / 1000;
    return answer;
  };
  const frames = ['c', 'b', 'a'].map((f, n) => frame(`src/${f}.js`, 'q', n + 1));
  const sentry = timed((tool) => tool, (tool) => (tool === 'get_issue_details' ? ms : 500), (tool, args) => (tool === 'find_organizations'
    ? result({organizations: [ownOrg], hasMore: false, nextCursor: null}) : tool === 'search_issues' ? result({issues: items}) : details(args.issueId, frames)));
  const s = makeStandIn({sentry, linear: timed((tool, args) => (tool !== 'list_issues' ? tool : /^"https:/.test(args.query) ? 'link' : 'fallback'), () => 500, answers), clock: c.now,
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
  const ctx = Object.create(s.ctx, {settings: {value: {...s.ctx.settings, githubRepos: 'acme-api=acme-example/api'}}, call: {value: async (address, args) => {
    if (REMOTE.has(address)) {
      const got = await s.ctx.call(address, args);
      if (typeof args.query === 'string' && searchThrows(args.query)) { onThrow(c.now()); throw new Error('the search failed'); }
      return got;
    }
    if (address !== FILE_COMMITS) return c.work(() => s.ctx.call(address, args));
    const row = ['commits', (c.now() - T0) / 1000, null];
    at.push(row);
    const answer = await fileCommits(args, c.later, c.now);
    row[2] = (c.now() - T0) / 1000;
    return answer;
  }}});
  sentryClock.now = c.now;
  try {
    const read = await c.run(readPhase(ctx, input, {clock: c.now, timer: c.timer}));
    return {...read, at, end: (c.now() - T0) / 1000};
  } catch (e) {
    await c.drain();
    throw e;
  } finally {
    sentryClock.now = () => T0;
    linearClock.now = () => T0;
  }
}
const commitOf = {sha: 'a'.repeat(40), date: '2026-11-20T10:00:00Z', authorLogin: 'jdoe'};
const TEN = Array.from({length: 10}, (_, k) => item(k + 1));

test('ten new issues, with Sentry taking 3 s for each one\'s details: GitHub is read for all ten', async () => {
  const {RESERVE_MS} = require('../lib/github');
  const r = await timedRead(TEN, {details: 3000, fileCommits: (args, later) => later(500, {output: {commits: [commitOf], more: false}})});
  assert.deepStrictEqual(r.report.issues.map((i) => i.github.state), Array(10).fill('ok'));
  assert.strictEqual(r.at.filter((a) => a[0] === 'commits').length, 30);
  assert.ok(r.end <= (NOT_AFTER - RESERVE_MS - T0) / 1000, 'the write phase\'s time is left whole');
});

test('the commits are read beside the fallback searches: neither waits for the other', async () => {
  const of = (r, what) => r.at.filter((a) => a[0] === what).map((a) => a.slice(1));
  const quick = await timedRead(TEN, {details: 500, fileCommits: (args, later) => later(500, {output: {commits: [commitOf], more: false}})});
  const links = Math.max(...of(quick, 'link').map((a) => a[1]));
  assert.strictEqual(Math.min(...of(quick, 'fallback').map((a) => a[0])), links);
  assert.strictEqual(Math.min(...of(quick, 'commits').map((a) => a[0])), links);
  // a GitHub call that never answers: every fallback search at the same time as before, and the phase ends at the cutoff
  const {RESERVE_MS} = require('../lib/github');
  const stuck = await timedRead(TEN, {details: 500, fileCommits: () => new Promise(() => {})});
  assert.deepStrictEqual(of(stuck, 'fallback'), of(quick, 'fallback'));
  assert.deepStrictEqual(stuck.report.issues.map((i) => i.github.state), Array(10).fill('unread'));
  assert.strictEqual(stuck.end, (NOT_AFTER - RESERVE_MS - T0) / 1000);
});

test('an issue already known to be undecided is not asked about on GitHub; one its fallback search leaves undecided is left out, the others whole', async () => {
  const noMatch = (tool, args) => {
    if (tool === 'get_team') return L.getTeamAnswer();
    // (the first issue's link search and the second's fallback search: lists not read to their end)
    if (args.query.endsWith('/ACME-API-1"') || /^ACME-API-2 /.test(args.query)) return L.listIssuesAnswer([], {cursor: 'cursor-1'});
    return L.listIssuesAnswer([]);
  };
  const r = await timedRead([item(1), item(2), item(3)], {details: 500, linear: noMatch, fileCommits: (args, later) => later(500, {output: {commits: [commitOf], more: false}})});
  assert.deepStrictEqual(r.report.issues.map((i) => [i.shortId, i.github.state]), [['ACME-API-3', 'ok']]);
  assert.deepStrictEqual(r.report.coverage.notChecked.map((n) => n.shortId), ['ACME-API-1', 'ACME-API-2']);
  assert.strictEqual(r.at.filter((a) => a[0] === 'commits').length, 6);
});

test('a fallback search that throws fails the run, and no GitHub call starts after it', async () => {
  let failedAt = null;
  const started = [];
  const r = timedRead(TEN, {details: 500, searchThrows: (query) => /^ACME-API-4 /.test(query), onThrow: (t) => { failedAt = t; },
    fileCommits: (args, later, now) => { started.push(now()); return later(500, {output: {commits: [commitOf], more: false}}); }});
  await assert.rejects(r, /the search failed/);
  assert.ok(failedAt != null && started.some((t) => t <= failedAt), 'GitHub was being read when it failed');
  assert.deepStrictEqual(started.filter((t) => t > failedAt), []);
});

test('an issue whose details give no first time is listed as not checked with its reason; the nine others are reported', async () => {
  const noTime = (shortId) => { const d = details(shortId, []); delete d.structuredContent.issue.firstSeen; return result(d.structuredContent); };
  const sentry = (tool, args) => (tool === 'find_organizations' ? result({organizations: [ownOrg], hasMore: false, nextCursor: null})
    : tool === 'search_issues' ? result({issues: TEN}) : args.issueId === 'ACME-API-4' ? noTime(args.issueId) : details(args.issueId, []));
  const s = makeStandIn({sentry, linear, clock: () => T0, settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
  const {report} = await readPhase(s.ctx, input, {clock: () => T0});
  assert.deepStrictEqual(report.issues.map((i) => i.shortId), TEN.map((i) => i.shortId).filter((id) => id !== 'ACME-API-4'));
  for (const i of report.issues) assert.ok(typeof i.draft.body === 'string', i.shortId);
  assert.deepStrictEqual(report.coverage.notChecked, [{shortId: 'ACME-API-4', what: 'an answer this module can\'t read'}]);
});
