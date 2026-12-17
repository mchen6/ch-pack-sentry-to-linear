'use strict';
// The scenario's handler, end to end on the stand-in: it runs the real cleaning chain (it never takes one from its
// input or its settings), and refuses input outside its keys before any call.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const {makeStandIn} = require('../testing/stand-in');
const fakes = require('./fixtures/write-fakes');
const {checked} = require('./fixtures/answer-schema');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');
const clock = require('../lib/clock');

const ORG = 'acme-example';
const T0 = Date.parse('2026-12-01T12:00:00Z');
const REDACT = 'ch-step-redact/redactService.redact';
const CLEAN = 'ch-step-log-clean/cleanService.clean';
const TITLE = 'TypeError: cannot read properties of undefined (reading "id")';
const result = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
const item = {shortId: 'ACME-API-1', title: TITLE, culprit: 'app.handler', firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z',
  occurrences: 3, usersImpacted: 1, projectSlug: 'acme-api', status: 'unresolved', assignedTo: null};
const sentry = (tool, args) => {
  if (tool === 'find_organizations') return result({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null});
  if (tool === 'search_issues') return result({issues: [item]});
  return result({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}], exceptions: []}});
};
// Linear: the team resolves, and every search finds nothing
const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
// Linear's answers in the shapes the probes recorded
const L = require('../testing/linear-answers');
const linear = (tool) => (tool === 'get_team' ? L.getTeamAnswer() : tool === 'save_issue' ? L.saveIssueAnswer() : L.listIssuesAnswer([]));
const standIn = () => makeStandIn({sentry, linear, clock: () => T0, partsDir: path.join(__dirname, 'fixtures', 'parts'),
  settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
// every answer the handler gives is checked against the action's output schema
const handler = async (...a) => {
  const r = await require('../handlers/reportService/sentry_to_linear')(...a);
  checked(r.output);
  return r;
};

test.before(() => { sentryClock.now = () => T0; clock.now = () => T0; });
test.after(() => { sentryClock.now = () => Date.now(); clock.now = () => Date.now(); fakes.reset(); });
test.beforeEach(() => fakes.reset());

test('the handler runs the real chain: round 0 is redact alone on the text Sentry gave', async () => {
  const s = standIn();
  const r = await handler({projects: ['acme-api'], window: 7}, s.ctx);
  const cleans = s.calls.filter((c) => c.remote === CLEAN);
  const redacts = s.calls.filter((c) => c.remote === REDACT);
  assert.ok(cleans.length > 0 && redacts.length > 0, 'the chain called its parts');
  // round 0: a redact call on the title's own line, as Sentry gave it, that is not the released order's (whose
  // input is log-clean's output)
  const raw = redacts.filter((c) => c.args.lines.includes(TITLE));
  assert.ok(raw.some((c) => !cleans.some((l) => l.n === c.n - 1)), 'round 0 took the title as Sentry gave it');
  assert.ok(r.output != null && typeof r.output.summary === 'string' && r.output.coverage.issuesListed === 1, 'the answer is assemble\'s report');
});

test('Sentry\'s first answer later than the run\'s time limit: the summary says Sentry wasn\'t searched, and nothing is written', async () => {
  let late = false;
  sentryClock.now = () => (late ? T0 + 37001 : T0);
  clock.now = sentryClock.now;
  try {
    const s = makeStandIn({sentry: (tool, args) => { late = true; return sentry(tool, args); }, linear, clock: () => clock.now(),
      partsDir: path.join(__dirname, 'fixtures', 'parts'), settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
    const {output} = await handler({projects: ['acme-api']}, s.ctx);
    assert.strictEqual(output.summary, 'Sentry wasn\'t searched: the run reached its time limit first. Try again later.');
    assert.strictEqual(output.more, false, 'a search not made says nothing about the rest');
    assert.deepStrictEqual(output.coverage, {issuesListed: 0, calls: 1, deadlineHit: true, notChecked: []});
    assert.ok(!s.calls.some((c) => /search_issues|save_issue|save_comment/.test(JSON.stringify(c))), 'no search and no write');
  } finally {
    sentryClock.now = () => T0;
    clock.now = () => T0;
  }
});

test('input outside its keys or shapes is refused as the caller\'s error, before any call', async () => {
  for (const bad of [{projects: ['acme-api'], chain: () => null}, {projects: ['acme-api'], window: 0}, {projects: ['acme-api'], window: 31},
    {projects: ['acme-api'], window: 1.5}, {projects: []}, {projects: 'acme-api'}, {}, null, [], 'x',
    ...['acme-example', 'acme-example/api:', 'acme-example/api:/src', 'acme-example/api:src/../x', 'acme-example/api:src ', 7].map((githubRepo) => ({projects: ['acme-api'], githubRepo}))]) {
    const s = standIn();
    await assert.rejects(handler(bad, s.ctx), (e) => e.code === 'INPUT_REJECTED' && e.kind === 'caller', JSON.stringify(bad));
    assert.strictEqual(s.calls.length, 0);
  }
});

// Sentry counts an issue's events over 1, 7, 14 or 30 days only (its periods 24h, 7d, 14d and 30d)
test('a window other than 1, 7, 14 or 30 days is refused with the reason, before any call', async () => {
  for (const window of [2, 3, 6, 8, 13, 15, 28, 29, 0, -7, 31, 90, 7.5, '7', null, true, [7]]) {
    const s = standIn();
    await assert.rejects(handler({projects: ['acme-api'], window}, s.ctx), (e) => e.code === 'INPUT_REJECTED' && e.kind === 'caller'
      && e.message === 'INPUT_REJECTED: window must be 1, 7, 14 or 30 days: for another number, Sentry\'s event counts would cover more days than the window', JSON.stringify(window));
    assert.deepStrictEqual([s.calls.length, fakes.calls.length], [0, 0], JSON.stringify(window));
  }
});

test('a window of 1, 7, 14 or 30 days is read as given, and 7 days when none is given', async () => {
  for (const [input, days] of [[{window: 1}, 1], [{window: 7}, 7], [{window: 14}, 14], [{window: 30}, 30], [{}, 7]]) {
    const s = standIn();
    const r = await handler({projects: ['acme-api'], ...input}, s.ctx);
    const searches = s.calls.filter((c) => c.tool === 'search_issues').map((c) => [c.args.query.match(/lastSeen:\S+/)[0], c.args.period]);
    assert.deepStrictEqual(searches, [[`lastSeen:-${days}d`, days === 1 ? '24h' : `${days}d`]], JSON.stringify(input));
    assert.strictEqual(Date.parse(r.output.window.to) - Date.parse(r.output.window.from), days * 86400000, JSON.stringify(input));
  }
});

test('an issue with no frames (an event with no exception): its draft has no frames section and no words about frames', async () => {
  const s = standIn();
  const r = await handler({projects: ['acme-api']}, s.ctx);
  assert.strictEqual(r.output.issues.length, 1, 'the issue is in the report');
  assert.deepStrictEqual(r.output.issues[0].frames, []);
  assert.ok(!/frame/i.test(JSON.stringify(r.output.issues[0].draft)));
});

test('the answer is the report with what was written, failed, may have been made or was drafted, and earlier calls\' writes', async () => {
  const s = standIn();
  const url = 'https://linear.app/acme-example/issue/ENG-90/fixture';
  const linearId = 'c0000000-0000-4000-8000-000000000090';
  fakes.answers = (action, input) => ({written: true, kind: 'create', linearId, identifier: 'ENG-90', url, teamId: TEAM});
  const r = await handler({projects: ['acme-api'], file: ['ACME-API-1']}, s.ctx);
  assert.deepStrictEqual(r.output.written, [{shortId: 'ACME-API-1', kind: 'create', linearId, identifier: 'ENG-90', url, teamId: TEAM}]);
  for (const k of ['writtenEarlier', 'failed', 'mayHaveBeenMade', 'drafted']) assert.deepStrictEqual(r.output[k], [], k);
  assert.strictEqual(r.output.issues.length, 1, 'the report is in the answer');
  assert.strictEqual(fakes.calls.filter((c) => c.action === 'createIssue')[0].input.notAfter, T0 + 37000, 'the run\'s cutoff');
});

// Each issue's Sentry project, as ch-access-sentry gives it, picks its repository from the githubRepos setting; the
// path asked is the frame's file with its scheme taken off. (No GitHub part stands in here: the call fails, and the
// issue's history is unread.)
test('each issue\'s Sentry project picks its repository from the githubRepos setting, and its frame\'s file is asked', async () => {
  const frames = [{filename: 'app:///lib/db.js', function: 'q', lineNo: 7, inApp: true}];
  const withFrames = (tool, args) => (tool === 'get_issue_details'
    ? result({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}], exceptions: [{type: 'Error', value: 'x', stacktrace: {frames}}]}})
    : sentry(tool, args));
  const s = makeStandIn({sentry: withFrames, linear, clock: () => T0, partsDir: path.join(__dirname, 'fixtures', 'parts'),
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}, scenario: {githubRepos: 'acme-api=acme-example/api:src'}}});
  const r = await handler({projects: ['acme-api']}, s.ctx);
  const asked = s.calls.filter((c) => c.remote === 'ch-access-github/githubService.fileCommits');
  assert.deepStrictEqual(asked.map((c) => [c.args.repo, c.args.path]), [['acme-example/api', 'src/lib/db.js']]);
  assert.deepStrictEqual(r.output.issues[0].github, {state: 'unread', repo: 'acme-example/api', source: 'setting', givenNotUsed: false});
});

// The GitHub step stops at its own cutoff, the run's less the writes' reserve: a call it is still waiting for there
// leaves its issue unread, and the writes run in the time kept for them.
test('a GitHub call not answered by the step\'s cutoff: the issue is unread, and the writes still run', async () => {
  const {FILE_COMMITS, RESERVE_MS} = require('../lib/github');
  const until = clock.until;
  let reach;
  clock.until = (t) => ({reached: new Promise((r) => { reach = () => { clock.now = () => t; r(); }; }), cancel: () => {}});
  try {
    const frames = [{filename: 'lib/db.js', function: 'q', lineNo: 7, inApp: true}];
    const withFrames = (tool, args) => (tool === 'get_issue_details'
      ? result({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}], exceptions: [{type: 'Error', value: 'x', stacktrace: {frames}}]}})
      : sentry(tool, args));
    const s = makeStandIn({sentry: withFrames, linear, clock: () => T0, partsDir: path.join(__dirname, 'fixtures', 'parts'),
      settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}, scenario: {githubRepos: 'acme-api=acme-example/api'}}});
    let asked = 0;
    const ctx = Object.create(s.ctx, {call: {value: (address, args) => {
      if (address !== FILE_COMMITS) return s.ctx.call(address, args);
      asked++;
      reach();
      return new Promise(() => {});
    }}});
    fakes.answers = () => ({written: true, kind: 'create', linearId: 'c0000000-0000-4000-8000-000000000090',
      identifier: 'ENG-90', url: 'https://linear.app/acme-example/issue/ENG-90/fixture', teamId: TEAM});
    const r = await handler({projects: ['acme-api'], file: ['ACME-API-1']}, ctx);
    assert.strictEqual(asked, 1);
    assert.strictEqual(clock.now(), T0 + 37000 - RESERVE_MS);
    assert.strictEqual(r.output.issues[0].github.state, 'unread');
    assert.deepStrictEqual(r.output.written.map((w) => w.shortId), ['ACME-API-1']);
  } finally {
    clock.until = until;
    clock.now = () => T0;
  }
});

// A file whose name only plain()'s mark rule changed goes through the real chain, is asked by its own name, and its
// commit is listed for the file as the draft shows it.
test('a frame file only plain()\'s mark rule changed is asked by its own name, and its commit is listed, not named', async () => {
  const {FILE_COMMITS} = require('../lib/github');
  const frames = [{filename: 'lib/__init__.py', function: 'load', lineNo: 3, inApp: true}];
  const withFrames = (tool, args) => (tool === 'get_issue_details'
    ? result({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}], exceptions: [{type: 'Error', value: 'x', stacktrace: {frames}}]}})
    : sentry(tool, args));
  const s = makeStandIn({sentry: withFrames, linear, clock: () => T0, partsDir: path.join(__dirname, 'fixtures', 'parts'),
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}, scenario: {githubRepos: 'acme-api=acme-example/api'}}});
  const asked = [];
  const sha = 'a'.repeat(40);
  const ctx = Object.create(s.ctx, {call: {value: async (address, args) => {
    if (address !== FILE_COMMITS) return s.ctx.call(address, args);
    asked.push(args.path);
    return {output: {commits: [{sha, date: '2026-11-20T10:00:00Z', authorLogin: 'jdoe'}], more: false}};
  }}});
  const r = await handler({projects: ['acme-api']}, ctx);
  assert.deepStrictEqual(asked, ['lib/__init__.py']);
  const g = r.output.issues[0].github;
  assert.strictEqual(g.state, 'ok');
  assert.deepStrictEqual(g.files.map((f) => [f.file, f.sha, f.named]), [['lib/init.py', sha, false]]);
  // the name as Sentry gave it is nowhere in the answer, the entry's frames, its draft and its commit line included
  assert.ok(!JSON.stringify(r.output).includes('__init__'), 'the answer holds the file\'s own name');
  assert.deepStrictEqual(r.output.issues[0].frames.map((f) => f.file), ['lib/init.py']);
  assert.ok(JSON.stringify(r.output.issues[0].draft).includes('lib/init.py'), 'the draft shows the frame as the chain left it');
  assert.ok(JSON.stringify(r.output.issues[0].draft).includes("to change a file in the stack trace shown whose name can't be given here, dated "), 'the commit line doesn\'t name the file');
});
