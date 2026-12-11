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
  return result({issue: {shortId: args.issueId}, event: {tags: [{key: 'level', value: 'error'}], exceptions: []}});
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

test('input outside its keys or shapes is refused as the caller\'s error, before any call', async () => {
  for (const bad of [{projects: ['acme-api'], chain: () => null}, {projects: ['acme-api'], window: 0}, {projects: ['acme-api'], window: 31},
    {projects: ['acme-api'], window: 1.5}, {projects: []}, {projects: 'acme-api'}, {}, null, [], 'x']) {
    const s = standIn();
    await assert.rejects(handler(bad, s.ctx), (e) => e.code === 'INPUT_REJECTED' && e.kind === 'caller', JSON.stringify(bad));
    assert.strictEqual(s.calls.length, 0);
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
  fakes.answers = (action, input) => ({written: true, kind: 'create', linearId, identifier: 'ENG-90', url, teamId: input.team});
  const r = await handler({projects: ['acme-api']}, s.ctx);
  assert.deepStrictEqual(r.output.written, [{shortId: 'ACME-API-1', kind: 'create', linearId, identifier: 'ENG-90', url, teamId: TEAM}]);
  for (const k of ['writtenEarlier', 'failed', 'mayHaveBeenMade', 'drafted']) assert.deepStrictEqual(r.output[k], [], k);
  assert.strictEqual(r.output.issues.length, 1, 'the report is in the answer');
  assert.strictEqual(fakes.calls.filter((c) => c.action === 'createIssue')[0].input.notAfter, T0 + 37000, 'the run\'s cutoff');
});
