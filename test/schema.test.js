'use strict';
// The action's declared schemas (api.json, schema.json): the input schema refuses what the handler refuses, except a
// window from 2 to 29 days that isn't 7 or 14, which the handler alone refuses, with its reason; the answer's report
// part is ch-step-issue-report's own output schema; the answer is closed and holds no field the runtime reserves; and
// the largest answer the tests can build stays inside the output schema.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {makeStandIn} = require('../testing/stand-in');
const fakes = require('./fixtures/write-fakes');
const {checked, input, schema} = require('./fixtures/answer-schema');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');
const clock = require('../lib/clock');
const api = require('../api.json');

const ORG = 'acme-example';
const T0 = Date.parse('2026-12-01T12:00:00Z');
const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
const L = require('../testing/linear-answers');
const output = schema.reportService.sentry_to_linear.output;

test.before(() => { sentryClock.now = () => T0; clock.now = () => T0; });
test.after(() => { sentryClock.now = () => Date.now(); clock.now = () => Date.now(); fakes.reset(); });
test.beforeEach(() => fakes.reset());

test('api.json points the action at its schemas in schema.json', () => {
  const action = api.device.serviceList['urn:ch-packs:serviceID:reportService'].actionList;
  assert.strictEqual(action.length, 1);
  assert.strictEqual(action[0].name, 'sentry_to_linear');
  assert.deepStrictEqual([action[0].input.schema, action[0].output.schema, action[0].fault.schema],
    ['/reportService/sentry_to_linear/input', '/reportService/sentry_to_linear/output', '/fault/reportService/sentry_to_linear/fault']);
});

test('the input schema takes what the handler takes and refuses what it refuses', () => {
  for (const good of [{projects: ['acme-api']}, {projects: ['acme-api', 'acme-web', 'acme_jobs'], window: 30}, {projects: ['a'], window: 1},
    {projects: ['a'], window: 7}, {projects: ['a'], window: 14}]) {
    assert.ok(input(good), JSON.stringify(good));
  }
  for (const bad of [{projects: ['acme-api'], chain: 'x'}, {projects: ['acme-api'], window: 0}, {projects: ['acme-api'], window: 31},
    {projects: ['acme-api'], window: 1.5}, {projects: []}, {projects: 'acme-api'}, {}, null, [], 'x', {projects: ['acme-api', 'acme-api']},
    {projects: ['a', 'b', 'c', 'd']}, {projects: ['Acme-API']}, {projects: ['-acme']}]) {
    assert.ok(!input(bad), JSON.stringify(bad));
  }
});

test('the window a caller may give is said where it is read: the tool\'s description, the field\'s title and the README', () => {
  const SEEN = 'Reads the unresolved Sentry issues seen in the last 1, 7, 14 or 30 days (7 if not given) in 1 to 3 projects ';
  const {description} = api.device.serviceList['urn:ch-packs:serviceID:reportService'].actionList[0];
  assert.ok(description.startsWith(SEEN), description.slice(0, 160));
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8').split('\n').some((l) => l.startsWith(SEEN)));
  assert.deepStrictEqual(schema.reportService.sentry_to_linear.input.properties.window,
    {title: 'how many days back to read: 1, 7, 14 or 30; 7 if not given', type: 'integer', minimum: 1, maximum: 30, default: 7});
});

test('the answer\'s report part is ch-step-issue-report\'s own output schema', () => {
  const part = require('@countinghouse/ch-step-issue-report/schema.json').issueReportService.assemble.output.properties;
  for (const k of ['window', 'issues', 'coverage']) assert.deepStrictEqual(output.properties[k], part[k], k);
});

test('the answer is closed, and holds no field named receipt (the runtime\'s, on a scenario\'s answer)', () => {
  assert.strictEqual(output.additionalProperties, false);
  assert.ok(!Object.prototype.hasOwnProperty.call(output.properties, 'receipt'));
});

// the longest link Linear's shape allows: 512 characters
const LONG_URL = (() => {
  const head = `https://linear.app/${'a'.repeat(64)}/issue/ENG-123456789/`;
  return head + 'b'.repeat(512 - head.length);
})();

test('the largest answer: ten issues, every list at its fullest, the longest ids and links, stays inside the output schema', async () => {
  const TITLE = 'TypeError: '.padEnd(500, 'x');
  const items = Array.from({length: 10}, (_, k) => ({shortId: `ACME-API-${k + 1}`, title: TITLE, culprit: 'app.'.padEnd(500, 'y'),
    firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', occurrences: 3, usersImpacted: 1, projectSlug: 'acme-api',
    status: 'unresolved', assignedTo: null}));
  const result = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
  const sentry = (tool, args) => {
    if (tool === 'find_organizations') return result({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null});
    if (tool === 'search_issues') return result({issues: items});
    return result({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}], exceptions: []}});
  };
  const linear = (tool) => (tool === 'get_team' ? L.getTeamAnswer() : tool === 'save_issue' ? L.saveIssueAnswer() : L.listIssuesAnswer([]));
  const s = makeStandIn({sentry, linear, clock: () => T0, partsDir: path.join(__dirname, 'fixtures', 'parts'),
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
  const r = await require('../handlers/reportService/sentry_to_linear')({projects: ['acme-api']}, s.ctx);
  assert.strictEqual(r.output.issues.length, 10, 'the report holds ten issues');
  const id = 'ENG-123456789';
  const linearId = 'a1b2c3d4-0000-4000-8000-00000000000';
  const ids = r.output.issues.map((i) => i.shortId);
  const text = 'z'.repeat(1000);
  const largest = {...r.output,
    summary: 's'.repeat(1000),
    written: ids.map((shortId, k) => ({shortId, kind: 'create', linearId: `${linearId}${k}`, identifier: id, url: LONG_URL, teamId: TEAM})),
    failed: ids.map((shortId, k) => ({shortId, kind: 'create', why: 'team', linearId: `${linearId}${k}`, identifier: id, url: LONG_URL, teamId: 'other', text})),
    mayHaveBeenMade: ids.map((shortId) => ({shortId, kind: 'comment', from: 'earlier', text})),
    drafted: ids.map((shortId) => ({shortId, why: 'cleaningUnreachable', text})),
    writtenEarlier: Array.from({length: 200}, (_, k) => ({shortId: ids[k % 10], kind: 'comment', linearId: `${linearId}${k % 10}`, identifier: id,
      url: LONG_URL, at: T0, text}))};
  checked(largest);
});
