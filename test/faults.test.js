'use strict';
// Fault injection on the stand-in: what pack 2 does when a remote or a part fails, through the installed parts and
// ch-access-linear's own createIssue, addComment and pending on a store in a fresh directory per row. A row changes
// one answer, or makes one part call fail; Linear's side is the same as write-real's.
// A write the remote never answers is ended by the stand-in's call timeout, as the runtime's ends it. Not here: a
// guard reference call cut by the runtime's output bound (the global bound cuts the Sentry read, which carries the
// same text, first; any failure of a reference call fails the run closed, below).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeStandIn} = require('../testing/stand-in');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');
const linearClock = require('@countinghouse/ch-access-linear/lib/clock'); // (the search's cutoff for whole texts)
const fakes = require('./fixtures/write-fakes');
const {checked} = require('./fixtures/answer-schema');
const {asBefore} = require('./fixtures/as-before');
const L = require('../testing/linear-answers');
const {readPhase} = require('../lib/read');
const {writePhase} = require('../lib/write');

const LIB = '@countinghouse/ch-access-linear/lib/';
const {makeCreateIssue} = require(`${LIB}create-issue`);
const {makeAddComment} = require(`${LIB}add-comment`);
const {makePending} = require(`${LIB}pending`);
const {makeScopes} = require(`${LIB}write-common`);
const {shippedDeps} = require(`${LIB}write-deps`);
const {openStore} = require(`${LIB}store`);

const PARTS_DIR = path.join(__dirname, 'fixtures', 'parts');
const ORG = 'acme-example';
const TEAM = L.TEAM_ID;
const HOUR = 3600 * 1000;
const T0 = Date.parse('2026-12-01T12:00:00Z');
const NOT_AFTER = T0 + 37000;
const input = {projects: ['acme-api'], days: 14, notAfter: NOT_AFTER};
const clock = () => T0;
const CLEAN = 'ch-step-log-clean/cleanService.clean';
const REDACT = 'ch-step-redact/redactService.redact';
const PLACEHOLDER = '(text withheld: it could not be cleaned safely; the original is in Sentry)';
const sentryResult = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
const linkOf = (shortId) => `https://${ORG}.sentry.io/issues/${shortId}`;
const sentryItem = (n) => ({shortId: `ACME-API-${n}`, title: `TimeoutError: upstream request ${n} exceeded`, culprit: 'app.handler',
  firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', occurrences: 100 - n, usersImpacted: 1, projectSlug: 'acme-api',
  status: 'unresolved', assignedTo: null});
const urlOf = (id) => `https://linear.app/acme-example/issue/${id}/fixture`;
// an open issue in the team holding a Sentry issue's link: the run comments on it
const holder = (shortId, n) => L.listItem({uuid: L.uuidOf(n), id: `ENG-${n}`, url: urlOf(`ENG-${n}`), teamId: TEAM,
  title: 'Something else', description: linkOf(shortId), statusType: 'started', createdAt: '2026-11-20T10:00:00Z'});

let tmp;
// a store more than a day old (so the comment cap can count), with nothing of this org in it
async function freshStore() {
  const dir = fs.mkdtempSync(path.join(tmp, 's-'));
  await (await openStore(dir, {clock: () => T0 - 25 * HOUR})).withLock(async (tx) => {
    await tx.open('other-example/OPS-1', {kind: 'create', team: TEAM, issueId: null});
    await tx.close('other-example/OPS-1', {notMade: 'late'});
  });
  return dir;
}
function realActions(dir) {
  const deps = {...shippedDeps({dataDir: dir, clock}), scopes: makeScopes()};
  return {createIssue: makeCreateIssue(deps), addComment: makeAddComment(deps), pending: makePending(deps)};
}
// Linear's side, as write-real's. `made` is what Linear holds: a save joins it, as the read-back shows.
function linearSide({holders = {}, made = []} = {}) {
  return (tool, args) => {
    if (tool === 'get_team') return L.getTeamAnswer();
    if (tool === 'list_issues') {
      if (args.query === undefined) return L.listIssuesAnswer(made);
      const m = /^"https:\/\/[^/]+\/issues\/(.+)"$/.exec(args.query);
      return L.listIssuesAnswer(m != null && holders[m[1]] != null ? [holders[m[1]]] : []);
    }
    if (tool === 'get_issue') {
      const it = Object.values(holders).find((x) => x.uuid === args.id);
      return it == null ? new Error('no such issue') : L.getIssueAnswer(it);
    }
    if (tool === 'list_comments') return L.listCommentsAnswer([]);
    if (tool === 'save_issue') {
      const k = 90 + made.length;
      const it = L.savedIssue({id: `ENG-${k}`, uuid: L.uuidOf(k), url: urlOf(`ENG-${k}`), teamId: args.team, title: args.title, description: args.description});
      made.push(L.listItem({...it, attachments: undefined, documents: undefined}));
      return L.text(it);
    }
    if (tool === 'save_comment') return L.saveCommentAnswer({id: L.uuidOf(800 + made.length), body: args.body});
    return new Error(`no route for ${tool}`);
  };
}
// A remote's transport failure as the runtime's client gives it (countinghouse lib/remote/client.js): an Error coded
// REMOTE_UNREACHABLE
const unreachable = () => Object.assign(new Error('The remote MCP server could not be reached'), {code: 'REMOTE_UNREACHABLE'});
// `sentryFails`: the Sentry tool that fails as a transport failure
// `frames`: the frames of every issue's latest event (none by default); `limits`: the stand-in's, as the runtime's
function standIn(items, linear, {sentryFails = null, frames = [], limits = {}} = {}) {
  const sentry = (tool, args) => {
    if (tool === sentryFails) return unreachable();
    if (tool === 'find_organizations') return sentryResult({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null});
    if (tool === 'search_issues') return sentryResult({issues: items});
    return sentryResult({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}],
      exceptions: frames.length === 0 ? [] : [{stacktrace: {frames}}]}});
  };
  return makeStandIn({sentry, linear, clock, partsDir: PARTS_DIR, limits,
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
}
// One run on store `dir`. `partFails(address, k)`: true makes the k-th read-phase call of that part address reject
// (the write phase's own last hop runs on ch-access-linear's ctx, untouched). -> {out, partCalls}
async function run(s, dir, {partFails = () => false} = {}) {
  fakes.real = realActions(dir);
  const partCalls = {};
  const ctx = Object.create(s.ctx);
  ctx.call = (address, args) => {
    partCalls[address] = (partCalls[address] || 0) + 1;
    return partFails(address, partCalls[address]) ? Promise.reject(new Error('the part could not be reached')) : s.ctx.call(address, args);
  };
  const r = await readPhase(ctx, input, {clock});
  return {out: checked(await writePhase(s.ctx, r, {notAfter: NOT_AFTER, clock, file: asBefore(r)})), partCalls};
}
const saves = (s) => s.calls.filter((c) => c.remote === 'linear' && (c.tool === 'save_issue' || c.tool === 'save_comment'));
const linearCalls = (s) => s.calls.filter((c) => c.remote === 'linear');
const threw = (s, remote, tool) => s.calls.filter((c) => c.remote === remote && c.tool === tool && c.threw).length;
const ids = (list) => list.map((e) => e.shortId);

test.before(() => {
  sentryClock.now = clock;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-pack-faults-'));
});
test.after(() => {
  sentryClock.now = () => Date.now();
  linearClock.now = () => Date.now();
  fakes.reset();
  fs.rmSync(tmp, {recursive: true, force: true});
});
test.beforeEach(() => fakes.reset());

test('Sentry down at the org check: the run is refused, and Linear is never called', async () => {
  const s = standIn([sentryItem(1)], linearSide(), {sentryFails: 'find_organizations'});
  await assert.rejects(run(s, await freshStore()));
  assert.strictEqual(threw(s, 'sentry', 'find_organizations'), 1, 'the org check is the call that failed');
  assert.strictEqual(linearCalls(s).length, 0);
});

test('Sentry down at the search: the transport failure ends the run, and Linear is never called', async () => {
  const s = standIn([sentryItem(1)], linearSide(), {sentryFails: 'search_issues'});
  await assert.rejects(run(s, await freshStore()), (e) => e.code === 'REMOTE_UNREACHABLE');
  assert.strictEqual(threw(s, 'sentry', 'search_issues'), 1);
  assert.strictEqual(linearCalls(s).length, 0);
});

test('Sentry down at an issue\'s details: that issue is not checked, says why, and gets no write', async () => {
  const s = standIn([sentryItem(1)], linearSide(), {sentryFails: 'get_issue_details'});
  const {out} = await run(s, await freshStore());
  assert.deepStrictEqual(out.coverage.notChecked, [{shortId: 'ACME-API-1', what: 'its details couldn\'t be read'}]);
  assert.strictEqual(out.issues.length, 0);
  assert.strictEqual(saves(s).length, 0);
});

test('Linear down between two writes: the first is written, the next fails on its team lookup, and the rest are drafted without a call', async () => {
  const live = linearSide();
  let down = false;
  const s = standIn([sentryItem(1), sentryItem(2), sentryItem(3)], (tool, args) => {
    if (down) return new Error('connection reset');
    const a = live(tool, args);
    if (tool === 'save_issue') down = true;
    return a;
  });
  const {out} = await run(s, await freshStore());
  assert.deepStrictEqual(ids(out.written), ['ACME-API-1']);
  assert.deepStrictEqual(out.failed.map((e) => [e.shortId, e.why]), [['ACME-API-2', 'teamUnread']]);
  assert.deepStrictEqual(out.drafted.map((e) => [e.shortId, e.why]), [['ACME-API-3', 'stopped']]);
  assert.strictEqual(saves(s).length, 1);
  // the one call after the save is ACME-API-2's team lookup, which fails; ACME-API-3 makes none
  const after = s.calls.slice(s.calls.findIndex((c) => c.tool === 'save_issue') + 1).filter((c) => c.remote === 'linear');
  assert.deepStrictEqual(after.map((c) => [c.tool, c.threw]), [['get_team', true]]);
});

test('a write made whose answer is lost: it may have been made; the next run lists it and makes no second one', async () => {
  const made = [];
  const live = linearSide({made});
  let lose = true;
  const dir = await freshStore();
  const first = standIn([sentryItem(1)], (tool, args) => {
    const a = live(tool, args);
    if (tool === 'save_issue' && lose) { lose = false; return new Error('connection dropped after the save'); }
    return a;
  });
  const r1 = (await run(first, dir)).out;
  assert.deepStrictEqual(ids(r1.mayHaveBeenMade), ['ACME-API-1']);
  assert.strictEqual(made.length, 1, 'Linear made it');
  fakes.reset();
  const second = standIn([sentryItem(1)], live);
  const r2 = (await run(second, dir)).out;
  assert.deepStrictEqual(ids(r2.mayHaveBeenMade), ['ACME-API-1']);
  assert.strictEqual(saves(second).length, 0);
  assert.strictEqual(made.length, 1, 'no second issue');
});

// (the call timeout is real time, as the runtime's: a short one, so the row ends quickly)
test('a write Linear never answers: the call times out, it may have been made, and the rest are drafted without a call', async () => {
  const made = [];
  const live = linearSide({made});
  const s = standIn([sentryItem(1), sentryItem(2)], (tool, args) => (tool === 'save_issue' ? new Promise(() => {}) : live(tool, args)),
    {limits: {remoteTimeoutMs: 200}});
  const {out} = await run(s, await freshStore());
  assert.deepStrictEqual(ids(out.mayHaveBeenMade), ['ACME-API-1']);
  assert.deepStrictEqual(out.written, []);
  assert.deepStrictEqual(out.drafted.map((e) => [e.shortId, e.why]), [['ACME-API-2', 'stopped']]);
  // the one save was asked once and ended by the timeout; nothing is asked of Linear after it
  const at = s.calls.findIndex((c) => c.tool === 'save_issue');
  assert.deepStrictEqual(s.calls.filter((c) => c.tool === 'save_issue').map((c) => c.answer && c.answer.code), ['REMOTE_TIMEOUT']);
  assert.deepStrictEqual(s.calls.slice(at + 1).filter((c) => c.remote === 'linear'), []);
});

// (the store's lock waits on real time, as shippedDeps builds it, up to its WAIT_MS: on an idle store the two runs take
// it in turn at once; only a store held past that would answer busy)
test('two runs at once on one machine: one writes, the other fails as a duplicate, and Linear holds one issue', async () => {
  const made = [];
  const live = linearSide({made});
  const dir = await freshStore();
  const a = standIn([sentryItem(1)], live);
  const b = standIn([sentryItem(1)], live);
  fakes.real = realActions(dir);
  const [ra, rb] = await Promise.all([readPhase(a.ctx, input, {clock}), readPhase(b.ctx, input, {clock})]);
  const outs = (await Promise.all([writePhase(a.ctx, ra, {notAfter: NOT_AFTER, clock, file: asBefore(ra)}), writePhase(b.ctx, rb, {notAfter: NOT_AFTER, clock, file: asBefore(rb)})])).map(checked);
  assert.deepStrictEqual(outs.map((o) => ids(o.written).length).sort(), [0, 1]);
  const loser = outs.find((o) => o.written.length === 0);
  assert.deepStrictEqual(loser.failed.map((e) => [e.shortId, e.why]), [['ACME-API-1', 'dup']]);
  assert.strictEqual(made.length, 1);
});

// the cleaning rows: ACME-API-1 has an open match (found by its link, so it is checked though its text is withheld),
// ACME-API-2 none (with its title withheld there is no word to search by: not checked)
const cleaningRun = async (partFails, {frames = []} = {}) => {
  const s = standIn([sentryItem(1), sentryItem(2)], linearSide({holders: {'ACME-API-1': holder('ACME-API-1', 41)}}), {frames});
  return {s, ...(await run(s, await freshStore(), {partFails}))};
};
const assertFailedClosed = ({s, out}) => {
  assert.strictEqual(saves(s).length, 0, 'nothing reaches Linear\'s saves');
  assert.deepStrictEqual(ids(out.written), []);
  assert.deepStrictEqual(out.drafted.map((e) => [e.shortId, e.why]), [['ACME-API-1', 'cleaningUnreachable']]);
  assert.deepStrictEqual(out.coverage.notChecked.map((e) => e.shortId), ['ACME-API-2']);
  // no free text of Sentry's in what is answered: every free-text field is the placeholder
  const [only] = out.issues;
  assert.strictEqual(only.title, PLACEHOLDER);
  assert.strictEqual(only.culprit, PLACEHOLDER);
  assert.ok(!JSON.stringify(out).includes('upstream request'), 'no title of Sentry\'s anywhere in the answer');
};

test('log-clean unreachable: nothing is written, and the drafts carry only the placeholder for free text', async () => {
  assertFailedClosed(await cleaningRun((address) => address === CLEAN));
});

test('redact unreachable: nothing is written, and the drafts carry only the placeholder for free text', async () => {
  assertFailedClosed(await cleaningRun((address) => address === REDACT));
});

// lib/batch.js: the guard's references are the chain's first calls -- log-clean then redact on the raw text (rel), and
// redact alone on the raw text (aloneRef: round 0's own redact call, or a call of its own when a frame's file had a
// leading part cut, as a scheme is); every other call is a round's
test('a guard reference call that fails alone, every other chain call answering: nothing of the run\'s text is written', async () => {
  for (const [address, k] of [[CLEAN, 1], [REDACT, 1], [REDACT, 2]]) {
    fakes.reset();
    assertFailedClosed(await cleaningRun((a, n) => a === address && n === k));
  }
});

test('with a frame\'s file cut (a scheme taken off), aloneRef is a redact call of its own, and its failure alone fails the run closed', async () => {
  const frames = [{filename: 'app:///lib/db.js', function: 'query', lineNo: 7, inApp: true}];
  const base = await cleaningRun(() => false, {frames});
  assert.strictEqual(saves(base.s).length > 0, true, 'without a failure the run writes');
  assert.strictEqual(base.partCalls[REDACT], 5, 'rel, round 0, aloneRef, then the round\'s two');
  fakes.reset();
  assertFailedClosed(await cleaningRun((a, n) => a === REDACT && n === 3, {frames}));
});
