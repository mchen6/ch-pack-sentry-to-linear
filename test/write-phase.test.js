'use strict';
// The write phase, on the stand-in with every read part's own handler and stand-ins for the write actions, which give
// any answer, those outside their shape too (test/fixtures/write-fakes.js; test/write-real.test.js runs the actions):
// one write at a time, the new issues before the comments; what each answer of a write action puts in the run's answer; the refusals
// that end the phase; earlier calls' writes; and no write for an issue whose match couldn't be decided.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const {makeStandIn} = require('../testing/stand-in');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');
const linearClock = require('@countinghouse/ch-access-linear/lib/clock'); // (the search's cutoff for whole texts)
const fakes = require('./fixtures/write-fakes');
const {checked} = require('./fixtures/answer-schema');
const {asBefore} = require('./fixtures/as-before');

const PARTS_DIR = path.join(__dirname, 'fixtures', 'parts');
const ORG = 'acme-example';
const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
const OTHER_TEAM = 'f1b2c3d4-0000-4000-8000-0123456789ab';
const T0 = Date.parse('2026-12-01T12:00:00Z');
const NOT_AFTER = T0 + 37000;
const sentryResult = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
// Linear's answers in the shapes the probes recorded
const L = require('../testing/linear-answers');
const linearResult = L.text;
const linkOf = (shortId) => `https://${ORG}.sentry.io/issues/${shortId}`;
// issue n has 100 - n events, so the report lists them in their numbers' order
const sentryItem = (n, over = {}) => ({shortId: `ACME-API-${n}`, title: `TimeoutError: upstream request ${n} exceeded`, culprit: 'app.handler',
  firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', occurrences: 100 - n, usersImpacted: 1, projectSlug: 'acme-api',
  status: 'unresolved', assignedTo: null, ...over});
let uuidN = 0;
const uuid = () => `c0000000-0000-4000-8000-${String(++uuidN).padStart(12, '0')}`;
const linearItem = (over = {}) => L.listItem({uuid: uuid(), id: 'ENG-41', teamId: TEAM, title: 'Something else', description: '', statusType: 'started',
  createdAt: '2026-11-20T10:00:00Z', completedAt: null, canceledAt: null, archivedAt: null, ...over});
const urlOf = (id) => `https://linear.app/acme-example/issue/${id}/fixture`;
// the store keeps a link cut after the issue's id, or none
const cutUrlOf = (id) => `https://linear.app/acme-example/issue/${id}`;

// routes: {link: {<shortId>: [items] | answer}, fallback: (query) => [items] | answer}
function standIn(items, routes = {}, {clock = () => T0} = {}) {
  const sentry = (tool, args) => {
    if (tool === 'find_organizations') return sentryResult({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null});
    if (tool === 'search_issues') return sentryResult({issues: items});
    return sentryResult({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}], exceptions: []}});
  };
  const page = (x) => (Array.isArray(x) ? L.listIssuesAnswer(x) : x);
  const linear = (tool, args) => {
    if (tool === 'get_team') return L.getTeamAnswer();
    if (tool === 'list_issues') {
      const m = /^"https:\/\/[^/]+\/issues\/(.+)"$/.exec(args.query);
      if (m != null) return page((routes.link || {})[m[1]] || []);
      return page(routes.fallback ? routes.fallback(args.query) : []);
    }
    if (tool === 'save_issue') return L.saveIssueAnswer();
    if (tool === 'save_comment') return L.saveCommentAnswer();
    return new Error(`no route for ${tool}`);
  };
  return makeStandIn({sentry, linear, clock, partsDir: PARTS_DIR,
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
}
const input = {projects: ['acme-api'], days: 14, notAfter: NOT_AFTER};
async function runWithText(s, {clock = () => T0, chainForTests} = {}) {
  const {readPhase} = require('../lib/read');
  const {writePhase} = require('../lib/write');
  const r = await readPhase(s.ctx, input, {clock, chainForTests});
  return checked(await writePhase(s.ctx, r, {notAfter: NOT_AFTER, clock, file: asBefore(r)}));
}
// the answer's lists without each entry's line (the rows below pin the outcomes; the line has its own row)
async function run(s, opts) {
  const out = await runWithText(s, opts);
  for (const k of ['failed', 'drafted', 'mayHaveBeenMade', 'writtenEarlier']) out[k] = out[k].map(({text, ...e}) => e);
  return out;
}
const created = (input, over = {}) => ({written: true, kind: 'create', linearId: uuid(), identifier: 'ENG-90', url: urlOf('ENG-90'), teamId: TEAM, ...over});
const commented = (input, over = {}) => ({written: true, kind: 'comment', linearId: uuid(), url: urlOf('ENG-41'), teamId: TEAM, ...over});
const writeCalls = () => fakes.calls.filter((c) => c.action !== 'pending');
const KEYS = ['drafted', 'failed', 'mayHaveBeenMade', 'written', 'writtenEarlier'];

test.before(() => { sentryClock.now = () => T0; linearClock.now = () => T0; });
test.after(() => { sentryClock.now = () => Date.now(); fakes.reset(); });
test.beforeEach(() => fakes.reset());

test('one write at a time, the creates before the comment: a create, a create naming a completed issue, and a comment; a possible match and a closed match are drafted; an issue not checked gets none', async () => {
  const s = standIn([1, 2, 3, 4, 5, 6].map((n) => sentryItem(n)), {link: {
    'ACME-API-2': [linearItem({id: 'ENG-41', description: linkOf('ACME-API-2')})],
    'ACME-API-3': [linearItem({id: 'ENG-42', description: linkOf('ACME-API-3'), statusType: 'completed', completedAt: '2026-11-25T10:00:00Z'})],
    'ACME-API-5': [linearItem({id: 'ENG-43', description: linkOf('ACME-API-5'), statusType: 'canceled', canceledAt: '2026-11-25T10:00:00Z'})],
    'ACME-API-6': linearResult({issues: [], hasNextPage: true})},
  fallback: (q) => (q.startsWith('ACME-API-4 ') ? [linearItem({id: 'ENG-77', title: 'Times out (ACME-API-4)'})] : [])});
  let active = 0;
  let most = 0;
  const answers = [];
  fakes.answers = async (action, input) => {
    active++; most = Math.max(most, active);
    await new Promise((r) => setImmediate(r));
    active--;
    const a = action === 'createIssue' ? created(input) : commented(input);
    answers.push([input.entry.shortId, a]);
    return a;
  };
  const out = await run(s);
  assert.strictEqual(most, 1, 'never two writes at once');
  assert.deepStrictEqual(writeCalls().map((c) => [c.action, c.input.entry.shortId]),
    [['createIssue', 'ACME-API-1'], ['createIssue', 'ACME-API-3'], ['addComment', 'ACME-API-2']]);
  for (const c of writeCalls()) {
    assert.deepStrictEqual(Object.keys(c.input).sort(), ['entry', 'notAfter', 'org', 'window'], 'no team: the write tools look it up from their own setting');
    assert.ok(c.input.org === ORG && c.input.notAfter === NOT_AFTER);
    assert.ok(!('draft' in c.input.entry), 'the entry goes without its draft');
  }
  const seenAgain = writeCalls()[1].input.entry.linear;
  assert.deepStrictEqual([seenAgain.match.id, seenAgain.match.open, seenAgain.possibleMatch], ['ENG-42', false, null], 'a create naming the completed one');
  assert.deepStrictEqual(Object.keys(out).filter((k) => KEYS.includes(k)).sort(), KEYS);
  answers.sort(([a], [b]) => (a < b ? -1 : 1));   // the list is in the report's order
  assert.deepStrictEqual(out.written, answers.map(([shortId, a]) => ({shortId, kind: a.kind, linearId: a.linearId, identifier: a.identifier ?? null, url: a.url, teamId: a.teamId})));
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-4', why: 'possibleMatch'}, {shortId: 'ACME-API-5', why: 'closedMatch'}]);
  assert.deepStrictEqual([out.failed, out.mayHaveBeenMade, out.writtenEarlier], [[], [], []]);
  assert.strictEqual(s.writes().length, 3);
  assert.ok(Array.isArray(out.issues) && out.coverage != null, 'the report is in the answer');
});

// A run whose first `open` issues, the most frequent, each have an open Linear issue, the others none; each write takes 3 s,
// and the writes start 15 s before the cutoff. answer(action, input) -> what the action answers
async function laterRun({issues, open, answer}) {
  const {readPhase} = require('../lib/read');
  const {writePhase} = require('../lib/write');
  let t = T0;
  const ns = Array.from({length: issues}, (_, k) => k + 1);
  const s = standIn(ns.map((n) => sentryItem(n)), {link: Object.fromEntries(ns.slice(0, open).map((n) => [`ACME-API-${n}`,
    [linearItem({id: `ENG-${40 + n}`, description: linkOf(`ACME-API-${n}`)})]]))}, {clock: () => t});
  const read = await readPhase(s.ctx, input, {clock: () => t});
  t = NOT_AFTER - 15000;
  fakes.answers = async (action, i) => { t += 3000; return answer(action, i); };
  return checked(await writePhase(s.ctx, read, {notAfter: NOT_AFTER, clock: () => t, file: asBefore(read)}));
}

test('a later run, the issues already in Linear the most frequent: the new ones are created before any comment, in the report\'s order, and the answer\'s lists keep the report\'s order', async () => {
  // each comment refused, as on an issue an earlier run created; before, five of them took all the time left
  const out = await laterRun({issues: 10, open: 8, answer: (action, i) => (action === 'createIssue' ? created(i) : {written: false, why: 'cap', cap: 'afterCreate'})});
  assert.deepStrictEqual(writeCalls().map((c) => [c.action, c.input.entry.shortId]), [['createIssue', 'ACME-API-9'], ['createIssue', 'ACME-API-10'],
    ['addComment', 'ACME-API-1'], ['addComment', 'ACME-API-2'], ['addComment', 'ACME-API-3'], ['addComment', 'ACME-API-4']]);
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-9', 'create'], ['ACME-API-10', 'create']]);
  assert.deepStrictEqual(out.failed.map((f) => f.shortId), ['ACME-API-1', 'ACME-API-2', 'ACME-API-3', 'ACME-API-4']);
  assert.deepStrictEqual(out.drafted.map((d) => [d.shortId, d.why]), [5, 6, 7, 8].map((n) => [`ACME-API-${n}`, 'late']));
  assert.deepStrictEqual(out.issues.map((i) => i.shortId), Array.from({length: 10}, (_, k) => `ACME-API-${k + 1}`));
});

test('comments and creates both written: each list is in the report\'s order, not the writes\'', async () => {
  const out = await laterRun({issues: 4, open: 2, answer: (action, i) => (action === 'createIssue' ? created(i) : commented(i))});
  assert.deepStrictEqual(writeCalls().map((c) => c.input.entry.shortId), ['ACME-API-3', 'ACME-API-4', 'ACME-API-1', 'ACME-API-2']);
  assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-1', 'ACME-API-2', 'ACME-API-3', 'ACME-API-4']);
});

test('a create that ends the phase ends it for the comments too, more frequent or not: they are drafted without a call', async () => {
  const out = await laterRun({issues: 4, open: 2, answer: () => ({written: false, why: 'rate'})});
  assert.deepStrictEqual(writeCalls().map((c) => [c.action, c.input.entry.shortId]), [['createIssue', 'ACME-API-3']]);
  assert.deepStrictEqual(out.failed.map((f) => [f.shortId, f.why]), [['ACME-API-3', 'rate']]);
  assert.deepStrictEqual(out.drafted.map((d) => [d.shortId, d.why]), [['ACME-API-1', 'stopped'], ['ACME-API-2', 'stopped'], ['ACME-API-4', 'stopped']]);
});

test('a write refused for that issue alone: it is listed as failed with its class, and the next issue is still written', async () => {
  for (const why of ['input', 'late', 'dup', 'store', 'busy', 'unread', 'unclear']) {
    fakes.reset();
    const s = standIn([sentryItem(1), sentryItem(2)]);
    fakes.answers = (action, input) => (input.entry.shortId === 'ACME-API-1' ? {written: false, why, detail: 'fixed text'} : created(input));
    const out = await run(s);
    assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-1', kind: 'create', why}], why);
    assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-2'], why);
  }
  for (const why of ['notOpen', 'team', 'unread', 'unclear']) {
    fakes.reset();
    const s = standIn([sentryItem(1), sentryItem(2)], {link: {'ACME-API-1': [linearItem({description: linkOf('ACME-API-1')})]}});
    fakes.answers = (action, input) => (action === 'addComment' ? {written: false, why, detail: 'fixed text'} : created(input));
    const out = await run(s);
    assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-1', kind: 'comment', why}], `a comment's ${why}`);
    assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-2'], why);
  }
});

test('the key can\'t write, Linear\'s rate limit, or the team in the settings couldn\'t be read or checked: that write fails and every later one is drafted without a call', async () => {
  for (const why of ['scope', 'rate', 'teamUnread']) {
    fakes.reset();
    const s = standIn([sentryItem(1), sentryItem(2), sentryItem(3)]);
    fakes.answers = (action, input) => (input.entry.shortId === 'ACME-API-2' ? {written: false, why, detail: 'fixed text'} : created(input));
    const out = await run(s);
    assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-1'], why);
    assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-2', kind: 'create', why}], why);
    assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-3', why: 'stopped'}], why);
    assert.strictEqual(writeCalls().length, 2, why);
  }
});

test('a create Linear answered in another team: it fails with that issue\'s own id and link, and the phase ends', async () => {
  const s = standIn([sentryItem(1), sentryItem(2)]);
  const stray = {linearId: uuid(), identifier: 'OPS-7', url: urlOf('OPS-7'), teamId: OTHER_TEAM};
  fakes.answers = () => ({written: false, why: 'team', detail: 'fixed text', ...stray});
  const out = await run(s);
  assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-1', kind: 'create', why: 'team', ...stray}]);
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-2', why: 'stopped'}]);
  assert.strictEqual(writeCalls().length, 1);
});

test('a write whose outcome isn\'t known (unknown, a throw, or an answer outside its shape): it may have been made, the phase ends, and the run still answers', async () => {
  const odd = [
    () => ({written: false, why: 'unknown', detail: 'fixed text'}),
    () => new Error('cut'),
    (input) => created(input, {linearId: 'ENG-90'}),
    (input) => created(input, {kind: 'comment'}),
    (input) => created(input, {teamId: undefined}),
    (input) => created(input, {teamId: OTHER_TEAM}),
    () => ({written: false, why: 'something new', detail: 'fixed text'}),
    () => ({written: 'yes'}),
    () => null
  ];
  for (const [k, first] of odd.entries()) {
    fakes.reset();
    const s = standIn([sentryItem(1), sentryItem(2)]);
    fakes.answers = (action, input) => (input.entry.shortId === 'ACME-API-1' ? first(input) : created(input));
    const out = await run(s);
    assert.deepStrictEqual(out.mayHaveBeenMade, [{shortId: 'ACME-API-1', kind: 'create', from: 'this'}], `case ${k}`);
    assert.deepStrictEqual([out.written, out.failed], [[], []], `case ${k}`);
    assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-2', why: 'stopped'}], `case ${k}`);
    assert.strictEqual(writeCalls().length, 1, `case ${k}`);
  }
});

test('past the cutoff before its turn, an issue is drafted without a call', async () => {
  let now = T0;
  const s = standIn([sentryItem(1), sentryItem(2)], {}, {clock: () => now});
  fakes.answers = (action, input) => { now = NOT_AFTER + 1; return created(input); };
  const out = await run(s, {clock: () => now});
  assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-1']);
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-2', why: 'late'}]);
  assert.strictEqual(writeCalls().length, 1);
});

test('earlier calls: a write that may have been made gets no new write and is listed; their made writes in about the last day are listed with their links', async () => {
  const s = standIn([sentryItem(1), sentryItem(2)]);
  const made = {key: `${ORG}/ACME-API-9`, kind: 'create', linearId: uuid(), teamId: TEAM, identifier: 'ENG-50', url: cutUrlOf('ENG-50'), at: T0 - 3600000};
  const noLink = {key: `${ORG}/ACME-API-8`, kind: 'comment', linearId: uuid(), teamId: TEAM, identifier: 'ENG-51', url: null, at: T0 - 7200000};
  fakes.pending = {openIntents: [{key: `${ORG}/ACME-API-1`, kind: 'create', team: TEAM, issueId: null, startedAt: T0 - 60000}], madeSince: [noLink, made]}; // oldest first, as the store gives them
  fakes.answers = (action, input) => created(input);
  const out = await run(s);
  assert.deepStrictEqual(writeCalls().map((c) => c.input.entry.shortId), ['ACME-API-2']);
  assert.deepStrictEqual(out.mayHaveBeenMade, [{shortId: 'ACME-API-1', kind: 'create', from: 'earlier'}]);
  assert.deepStrictEqual(out.writtenEarlier, [{shortId: 'ACME-API-8', kind: 'comment', linearId: noLink.linearId, identifier: 'ENG-51', url: null, at: noLink.at},
    {shortId: 'ACME-API-9', kind: 'create', linearId: made.linearId, identifier: 'ENG-50', url: made.url, at: made.at}]);
});

// on the stand-in only: most of these are answers ch-access-linear's pending never gives (its unreadable store is in
// test/write-real.test.js)
test('earlier writes that can\'t be read (the store unread, a throw, or records outside their shape): every write is drafted, and the run answers', async () => {
  const bad = [
    {unread: 'store'}, {unread: 'busy'}, new Error('cut'), null, {openIntents: []},
    {openIntents: [{key: 'other-org/ACME-API-1', kind: 'create', team: TEAM, issueId: null, startedAt: T0}], madeSince: []},
    {openIntents: [{key: `${ORG}/ACME-API-1`, kind: 'create', team: OTHER_TEAM, issueId: null, startedAt: T0}], madeSince: []},
    {openIntents: [], madeSince: [{key: `${ORG}/ACME-API-9`, kind: 'create', linearId: uuid(), teamId: TEAM, identifier: 'ENG-1', url: 'http://linear.app/acme-example/issue/ENG-1', at: T0}]},
    {openIntents: [], madeSince: [{key: `${ORG}/ACME-API-9`, kind: 'create', linearId: uuid(), teamId: TEAM, identifier: 'ENG-1', url: urlOf('ENG-1'), at: T0}]},
    {openIntents: [], madeSince: [{key: `${ORG}/ACME-API-9`, kind: 'edit', linearId: uuid(), teamId: TEAM, identifier: 'ENG-1', url: cutUrlOf('ENG-1'), at: T0}]},
    {openIntents: [], madeSince: [{key: `${ORG}/ACME-API-9`, kind: 'create', linearId: uuid(), teamId: TEAM, url: cutUrlOf('ENG-1'), at: T0}]},
    {openIntents: [], madeSince: [{key: `${ORG}/ACME-API-9`, kind: 'create', linearId: uuid(), teamId: TEAM, identifier: 'eng-1', url: cutUrlOf('ENG-1'), at: T0}]},
    {openIntents: [], madeSince: [{key: `${ORG}/ACME-API-9`, kind: 'create', linearId: uuid(), teamId: TEAM, identifier: null, url: cutUrlOf('ENG-1'), at: T0}]},
    {openIntents: [], madeSince: [{key: `${ORG}/ACME-API-9`, kind: 'create', linearId: uuid(), teamId: TEAM, identifier: 'eng-1', url: null, at: T0}]},
    {openIntents: [], madeSince: [{key: `${ORG}/ACME-API-9`, kind: 'create', linearId: uuid(), teamId: OTHER_TEAM, identifier: 'ENG-1', url: null, at: T0}]}
  ];
  for (const [k, pending] of bad.entries()) {
    fakes.reset();
    fakes.pending = pending;
    fakes.answers = (action, input) => created(input);
    const s = standIn([sentryItem(1), sentryItem(2, {title: 'Times out'})], {fallback: () => [linearItem({id: 'ENG-77', title: 'about ACME-API-2'})]});
    const out = await run(s);
    assert.strictEqual(writeCalls().length, 0, `case ${k}`);
    assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-1', why: 'storeUnread'}, {shortId: 'ACME-API-2', why: 'possibleMatch'}], `case ${k}`);
    assert.deepStrictEqual([out.writtenEarlier, out.mayHaveBeenMade], [[], []], `case ${k}`);
    assert.strictEqual(s.writes().length, 0, `case ${k}`);
  }
});

test('an issue whose match couldn\'t be decided gets no write, whatever the cause', async () => {
  const twins = [linearItem({id: 'ENG-1', description: linkOf('ACME-API-2')}), linearItem({id: 'ENG-2', description: linkOf('ACME-API-2')})];
  const causes = {
    'a link search not read to its end': [[sentryItem(1)], {link: {'ACME-API-1': linearResult({issues: [], hasNextPage: true})}}],
    'a tie': [[sentryItem(2)], {link: {'ACME-API-2': twins}}],
    'no word to search by': [[sentryItem(1, {title: 'a 1 b2 [x]'})], {}],
    'a fallback search not read to its end': [[sentryItem(1)], {fallback: () => linearResult({issues: [], hasNextPage: true})}],
    'a match with no id the answer can name': [[sentryItem(1)], {link: {'ACME-API-1': [linearItem({id: 'eng-41', description: linkOf('ACME-API-1')})]}}]
  };
  for (const [cause, [items, routes]] of Object.entries(causes)) {
    fakes.reset();
    fakes.answers = (action, input) => (action === 'createIssue' ? created(input) : commented(input));
    const s = standIn(items, routes);
    const out = await run(s);
    assert.strictEqual(writeCalls().length, 0, cause);
    assert.strictEqual(s.writes().length, 0, cause);
    assert.strictEqual(out.coverage.notChecked.length, 1, cause);
    assert.deepStrictEqual([out.written, out.failed, out.drafted, out.mayHaveBeenMade], [[], [], [], []], cause);
  }
  fakes.reset();
  fakes.answers = (action, input) => created(input);
  let now = T0;
  const late = standIn([sentryItem(1)], {}, {clock: () => now});
  const out = await run(late, {clock: () => now, chainForTests: async (f) => { now = NOT_AFTER + 1; return {texts: f, withheld: 0, failed: false}; }});
  assert.strictEqual(writeCalls().length + late.writes().length, 0, 'a fallback search past the cutoff');
  assert.strictEqual(out.coverage.notChecked.length, 1);
});

test('the cleaning steps out of reach: nothing is written, every write is drafted and says why, before the cutoff or past it', async () => {
  const PH = '(text withheld: it could not be cleaned safely; the original is in Sentry)';
  // an open match and a completed one: with every title withheld, an issue with no match has no word to search by and
  // isn't checked, so these two are the writes the run would make
  const items = [sentryItem(1), sentryItem(2)];
  const routes = {link: {'ACME-API-1': [linearItem({id: 'ENG-40', description: linkOf('ACME-API-1'), statusType: 'completed', completedAt: '2026-11-25T10:00:00Z'})],
    'ACME-API-2': [linearItem({id: 'ENG-41', description: linkOf('ACME-API-2')})]}};
  fakes.answers = (action, input) => (action === 'createIssue' ? created(input) : commented(input));
  const s = standIn(items, routes);
  const out = await run(s, {chainForTests: async (f) => ({texts: f.map((t) => (t == null ? t : PH)), withheld: f.length, failed: true})});
  assert.strictEqual(writeCalls().length + s.writes().length, 0);
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-1', why: 'cleaningUnreachable'}, {shortId: 'ACME-API-2', why: 'cleaningUnreachable'}]);
  fakes.reset();
  fakes.answers = (action, input) => (action === 'createIssue' ? created(input) : commented(input));
  let now = T0;
  const late = standIn(items, routes, {clock: () => now});
  const lateOut = await run(late, {clock: () => now, chainForTests: async (f) => { now = NOT_AFTER + 1; return {texts: f.map(() => PH), withheld: f.length, failed: true}; }});
  assert.strictEqual(writeCalls().length, 0);
  assert.deepStrictEqual(lateOut.drafted.map((d) => d.why), ['late', 'late'], 'past the cutoff, the time limit is the reason');
});

test('a limit reached: that write fails and says which limit; a limit of the team or the machine drafts later writes of the same kind without a call, one comment an issue every 23 hours does not', async () => {
  const open = (n) => [linearItem({id: `ENG-${40 + n}`, description: linkOf(`ACME-API-${n}`)})];
  // issues 1 and 3 are creates, 2 and 4 comments
  const routes = {link: {'ACME-API-2': open(2), 'ACME-API-4': open(4)}};
  const items = [1, 2, 3, 4].map((n) => sentryItem(n));
  const cases = [['createIssue', 'creates'], ['createIssue', 'teamCreates'], ['createIssue', 'readBack'], ['createIssue', 'tooMany'], ['addComment', 'comments'], ['addComment', 'storeYoung']];
  for (const [action, cap] of cases) {
    fakes.reset();
    const first = action === 'createIssue' ? 'ACME-API-1' : 'ACME-API-2';
    const later = action === 'createIssue' ? 'ACME-API-3' : 'ACME-API-4';
    fakes.answers = (a, input) => (a === action ? {written: false, why: 'cap', cap, detail: 'fixed text'} : a === 'createIssue' ? created(input) : commented(input));
    const out = await run(standIn(items, routes));
    const kind = action === 'createIssue' ? 'create' : 'comment';
    assert.deepStrictEqual(out.failed, [{shortId: first, kind, why: 'cap', cap}], cap);
    assert.deepStrictEqual(out.drafted, [{shortId: later, why: 'capped'}], cap);
    assert.deepStrictEqual(writeCalls().filter((c) => c.action === action).map((c) => c.input.entry.shortId), [first], `${cap}: no later call of that kind`);
    assert.deepStrictEqual(out.written.map((w) => w.shortId), action === 'createIssue' ? ['ACME-API-2', 'ACME-API-4'] : ['ACME-API-1', 'ACME-API-3'], `${cap}: the other kind is still written, before and after`);
  }
  fakes.reset();
  fakes.answers = (a, input) => (a === 'addComment' && input.entry.shortId === 'ACME-API-2' ? {written: false, why: 'cap', cap: 'oneADay', detail: 'fixed text'}
    : a === 'createIssue' ? created(input) : commented(input));
  const out = await run(standIn(items, routes));
  assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-2', kind: 'comment', why: 'cap', cap: 'oneADay'}]);
  assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-1', 'ACME-API-3', 'ACME-API-4'], 'one comment an issue every 23 hours stops only that issue');
});

test('a comment on an issue pack 2 created in the last day stops only that issue, and its draft stays in the answer, as for one comment a day', async () => {
  const routes = {link: {'ACME-API-2': [linearItem({id: 'ENG-42', description: linkOf('ACME-API-2')})], 'ACME-API-4': [linearItem({id: 'ENG-44', description: linkOf('ACME-API-4')})]}};
  const items = [1, 2, 3, 4].map((n) => sentryItem(n));
  const outs = {};
  for (const cap of ['oneADay', 'afterCreate']) {
    fakes.reset();
    fakes.answers = (a, input) => (a === 'addComment' && input.entry.shortId === 'ACME-API-2' ? {written: false, why: 'cap', cap, detail: 'fixed text'}
      : a === 'createIssue' ? created(input) : commented(input));
    const out = await run(standIn(items, routes));
    assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-2', kind: 'comment', why: 'cap', cap}], cap);
    assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-1', 'ACME-API-3', 'ACME-API-4'], `${cap}: the later comment is still written`);
    assert.deepStrictEqual(out.mayHaveBeenMade, [], `${cap}: a known refusal, not a write that may have been made`);
    outs[cap] = out.issues.find((i) => i.shortId === 'ACME-API-2');
  }
  assert.strictEqual(outs.afterCreate.draft.kind, 'comment', 'the comment\'s draft is in the answer');
  assert.deepStrictEqual(outs.afterCreate.draft, outs.oneADay.draft, 'the same draft as for one comment a day');
});

test('a limit refusal that doesn\'t say which limit, or names one of the other kind, isn\'t known: it may have been made', async () => {
  for (const [action, cap] of [['createIssue', undefined], ['createIssue', 'comments'], ['addComment', 'creates'], ['createIssue', 'other']]) {
    fakes.reset();
    const routes = action === 'addComment' ? {link: {'ACME-API-1': [linearItem({description: linkOf('ACME-API-1')})]}} : {};
    fakes.answers = () => ({written: false, why: 'cap', cap, detail: 'fixed text'});
    const out = await run(standIn([sentryItem(1)], routes));
    assert.strictEqual(out.mayHaveBeenMade.length, 1, String(cap));
    assert.deepStrictEqual(out.failed, [], String(cap));
  }
});

test('Linear\'s readable id rides with a write: kept when it has the id\'s shape, null otherwise, and the write still counts', async () => {
  for (const [identifier, want] of [['ENG-90', 'ENG-90'], [undefined, null], ['eng-90', null], [42, null], ['ENG-90\n', null]]) {
    fakes.reset();
    fakes.answers = (action, input) => created(input, {identifier});
    const out = await run(standIn([sentryItem(1)]));
    assert.strictEqual(out.written.length, 1, String(identifier));
    assert.strictEqual(out.written[0].identifier, want, String(identifier));
  }
  for (const [identifier, want] of [['OPS-7', 'OPS-7'], [undefined, null], ['ops 7', null]]) {
    fakes.reset();
    fakes.answers = () => ({written: false, why: 'team', detail: 'fixed text', linearId: uuid(), identifier, url: urlOf('OPS-7'), teamId: OTHER_TEAM});
    const out = await run(standIn([sentryItem(1)]));
    assert.strictEqual(out.failed[0].identifier, want, String(identifier));
  }
});

test('a write whose link Linear\'s answer doesn\'t give in its shape still counts as written, with no link; a create in another team too', async () => {
  for (const url of [null, undefined, 'https://evil.example.invalid/issue/ENG-90', 'https://linear.app/acme-example/issue/ENG-90?x=1']) {
    fakes.reset();
    const routes = {link: {'ACME-API-2': [linearItem({id: 'ENG-41', description: linkOf('ACME-API-2')})]}};
    fakes.answers = (action, input) => (action === 'createIssue' ? created(input, {url}) : commented(input, {url}));
    const out = await run(standIn([sentryItem(1), sentryItem(2)], routes));
    assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.url]), [['ACME-API-1', null], ['ACME-API-2', null]], String(url));
    assert.deepStrictEqual(out.mayHaveBeenMade, [], String(url));
    fakes.reset();
    fakes.answers = () => ({written: false, why: 'team', detail: 'fixed text', linearId: uuid(), identifier: 'OPS-7', url, teamId: OTHER_TEAM});
    const team = await run(standIn([sentryItem(1)]));
    assert.deepStrictEqual([team.failed[0].why, team.failed[0].url], ['team', null], String(url));
  }
});

test('every entry says what happened in its line, and the summary counts each clause by its outcomes', async () => {
  const AFTER = 'The run went on with the next one.';
  const s = standIn([1, 2, 3, 4, 5, 6].map((n) => sentryItem(n)), {link: {
    'ACME-API-2': [linearItem({id: 'ENG-41', description: linkOf('ACME-API-2')})],
    'ACME-API-3': [linearItem({id: 'ENG-42', description: linkOf('ACME-API-3'), statusType: 'completed', completedAt: '2026-11-25T10:00:00Z'})],
    'ACME-API-5': [linearItem({id: 'ENG-43', url: urlOf('ENG-43'), description: linkOf('ACME-API-5'), statusType: 'canceled', canceledAt: '2026-11-25T10:00:00Z'})]},
  fallback: (q) => (q.startsWith('ACME-API-4 ') ? [linearItem({id: 'ENG-77', url: urlOf('ENG-77'), title: 'Times out (ACME-API-4)'})] : [])});
  fakes.pending = {openIntents: [], madeSince: [{key: `${ORG}/ACME-API-9`, kind: 'create', linearId: uuid(), teamId: TEAM, identifier: 'ENG-60',
    url: 'https://linear.app/acme-example/issue/ENG-60', at: T0 - 3600000}]};
  fakes.answers = (action, input) => (action === 'addComment' ? {written: false, why: 'notOpen', detail: 'fixed text'}
    : input.entry.shortId === 'ACME-API-3' ? {written: false, why: 'cap', cap: 'creates', detail: 'fixed text'} : created(input));
  const out = await runWithText(s);
  assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-1']);
  assert.deepStrictEqual(out.failed.map((f) => [f.shortId, f.text]), [
    ['ACME-API-2', `Not written: its Linear issue is no longer open. ${AFTER}`],
    ['ACME-API-3', 'This pack has reached its limit on new issues in this team (at most 20 for each Sentry organization in any 24 hours), so the rest of the new issues are drafts.']]);
  assert.deepStrictEqual(out.drafted.map((d) => [d.shortId, d.why, d.text]), [
    ['ACME-API-4', 'possibleMatch', 'Drafted: this may already be in Linear as ENG-77 https://linear.app/acme-example/issue/ENG-77. If it isn\'t, name its short id in the file input to file it.'],
    ['ACME-API-5', 'closedMatch', 'Drafted: this matches the closed Linear issue ENG-43 https://linear.app/acme-example/issue/ENG-43, so this pack doesn\'t write to it. If the error is back, reopen that issue or add to it by hand.'],
    ['ACME-API-6', 'capped', 'Drafted: new issues aren\'t being written in this run (see above).']]);
  assert.deepStrictEqual(out.writtenEarlier.map((w) => w.text), ['Written by an earlier run in about the last day: ENG-60 https://linear.app/acme-example/issue/ENG-60']);
  assert.strictEqual(out.summary, '6 Sentry issues in the window, most frequent first: 1 with a Linear issue (not written); 2 with none (1 created, 1 drafted); '
    + '2 matched a closed Linear issue (1 not written, 1 drafted); 1 with a possible match to check (an issue drafted). New issues are filed only when you name them: give the short ids of the drafts to file in the file input.');
});

test('a possible or closed match whose link isn\'t in Linear\'s shape is named by its id alone; a may-have-been-made write says so', async () => {
  const s = standIn([1, 2, 3].map((n) => sentryItem(n)), {link: {
    'ACME-API-2': [linearItem({id: 'ENG-43', url: 'https://evil.example.invalid/issue/ENG-43', description: linkOf('ACME-API-2'), statusType: 'canceled', canceledAt: '2026-11-25T10:00:00Z'})]},
  fallback: (q) => (q.startsWith('ACME-API-1 ') ? [linearItem({id: 'ENG-77', url: urlOf('ENG-78'), title: 'Times out (ACME-API-1)'})] : [])});
  fakes.answers = () => ({written: false, why: 'unknown', detail: 'fixed text'});
  const out = await runWithText(s);
  assert.deepStrictEqual(out.drafted.map((d) => d.text), ['Drafted: this may already be in Linear as ENG-77. If it isn\'t, name its short id in the file input to file it.',
    'Drafted: this matches the closed Linear issue ENG-43, so this pack doesn\'t write to it. If the error is back, reopen that issue or add to it by hand.']);
  assert.deepStrictEqual(out.mayHaveBeenMade.map((m) => m.text), ['Linear didn\'t confirm this issue, so it may have been made. Check the team before adding it by hand.']);
});

test('a later write of a kind whose limit was reached says which kind isn\'t being written', async () => {
  const open = (n) => [linearItem({id: `ENG-${40 + n}`, description: linkOf(`ACME-API-${n}`)})];
  fakes.answers = (action, input) => (action === 'addComment' ? {written: false, why: 'cap', cap: 'comments', detail: 'fixed text'} : created(input));
  const out = await runWithText(standIn([1, 2].map((n) => sentryItem(n)), {link: {'ACME-API-1': open(1), 'ACME-API-2': open(2)}}));
  assert.deepStrictEqual(out.drafted.map((d) => [d.shortId, d.text]), [['ACME-API-2', 'Drafted: comments aren\'t being written in this run (see above).']]);
});

test('earlier calls are read for this org and team; a made write with no readable id, or with no team, is still listed', async () => {
  const s = standIn([sentryItem(1)]);
  const noId = {key: `${ORG}/ACME-API-8`, kind: 'create', linearId: uuid(), teamId: TEAM, identifier: null, url: null, at: T0 - 7200000};
  const noTeam = {key: `${ORG}/ACME-API-9`, kind: 'comment', linearId: uuid(), teamId: null, identifier: 'ENG-52', url: cutUrlOf('ENG-52'), at: T0 - 3600000};
  fakes.pending = {openIntents: [], madeSince: [noId, noTeam]};
  fakes.answers = (action, input) => created(input);
  const out = await runWithText(s);
  assert.deepStrictEqual(fakes.calls.filter((c) => c.action === 'pending').map((c) => c.input), [{org: ORG, team: TEAM}]);
  assert.deepStrictEqual(out.writtenEarlier.map(({text, ...w}) => w), [
    {shortId: 'ACME-API-8', kind: 'create', linearId: noId.linearId, identifier: null, url: null, at: noId.at},
    {shortId: 'ACME-API-9', kind: 'comment', linearId: noTeam.linearId, identifier: 'ENG-52', url: noTeam.url, at: noTeam.at}]);
  assert.deepStrictEqual(out.writtenEarlier.map((w) => w.text), [
    'Written by an earlier run in about the last day (Linear\'s answer gave no id for it).',
    `Written by an earlier run in about the last day: ENG-52 ${noTeam.url}`]);
  assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-1']);
});

// A possible match the user names in file is written like any other create: the summary's clause says what happened
// to it -- created, may have been made, not written -- and "an issue drafted" only for one not named
// (each issue's title search finds a Linear issue of its own whose title holds its short id: a possible match)
const possibleOf = (q) => {
  const m = /^(ACME-API-(\d+)) /.exec(q);
  return m == null ? [] : [linearItem({id: `ENG-7${m[2]}`, url: urlOf(`ENG-7${m[2]}`), title: `Times out (${m[1]})`})];
};
async function runNamed(count, named, answer) {
  fakes.reset();
  fakes.answers = answer;
  const s = standIn(Array.from({length: count}, (_, i) => sentryItem(i + 1)), {fallback: possibleOf});
  const {readPhase} = require('../lib/read');
  const {writePhase} = require('../lib/write');
  const r = await readPhase(s.ctx, input, {clock: () => T0});
  assert.deepStrictEqual(r.decisions.map((d) => d.action), r.decisions.map(() => 'draft'), 'every issue a possible match');
  return checked(await writePhase(s.ctx, r, {notAfter: NOT_AFTER, clock: () => T0, file: named}));
}
// the summary's first sentence: the clauses
const clausesOf = (out) => out.summary.slice(0, out.summary.indexOf(').') + 2);
const ONE = '1 Sentry issue in the window, most frequent first: 1 with a possible match to check';
const madeAnswer = (action, i) => created(i);

test('a named possible match that is created: its clause says created', async () => {
  const out = await runNamed(1, ['ACME-API-1'], madeAnswer);
  assert.strictEqual(clausesOf(out), `${ONE} (created).`);
  assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-1']);
  // (named and created: nothing is left to name, so the summary doesn't ask for it)
  assert.ok(!out.summary.includes('New issues are filed only when you name them'), out.summary);
});

test('a named possible match whose create may have been made: its clause says so', async () => {
  const out = await runNamed(1, ['ACME-API-1'], () => ({written: false, why: 'unknown', detail: 'fixed text'}));
  assert.strictEqual(clausesOf(out), `${ONE} (may have been made).`);
  assert.deepStrictEqual(out.mayHaveBeenMade.map((m) => m.shortId), ['ACME-API-1']);
});

test('a named possible match whose create is refused: its clause says not written', async () => {
  const out = await runNamed(1, ['ACME-API-1'], () => ({written: false, why: 'dup', detail: 'fixed text'}));
  assert.strictEqual(clausesOf(out), `${ONE} (not written).`);
  assert.deepStrictEqual(out.failed.map((f) => f.shortId), ['ACME-API-1']);
});

test('a possible match not named: its clause says an issue drafted, and nothing is written', async () => {
  const out = await runNamed(1, [], madeAnswer);
  assert.strictEqual(clausesOf(out), `${ONE} (an issue drafted).`);
  assert.deepStrictEqual(out.written, []);
});

test('two possible matches, one named and created: the clause counts each outcome', async () => {
  const out = await runNamed(2, ['ACME-API-2'], madeAnswer);
  assert.strictEqual(clausesOf(out), '2 Sentry issues in the window, most frequent first: 2 with a possible match to check (1 created, 1 drafted).');
  assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-2']);
});
