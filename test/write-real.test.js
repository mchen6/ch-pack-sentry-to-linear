'use strict';
// The write phase on ch-access-linear's own createIssue, addComment and pending (the installed part's lib, built as its
// handlers build them, on its store in a fresh directory per row and on the row's clock). Every outcome is reached
// from Linear's side: the routes answer the part's reads and writes, and a row changes one answer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {makeStandIn} = require('../testing/stand-in');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');
const linearClock = require('@countinghouse/ch-access-linear/lib/clock'); // (the search's cutoff for whole texts)
const fakes = require('./fixtures/write-fakes');
const {checked} = require('./fixtures/answer-schema');
const {asBefore} = require('./fixtures/as-before');
const L = require('../testing/linear-answers');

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
const OTHER_TEAM = 'f1b2c3d4-0000-4000-8000-0123456789ab';
const HOUR = 3600 * 1000;
const T0 = Date.parse('2026-12-01T12:00:00Z');
const NOT_AFTER = T0 + 37000;
const input = {projects: ['acme-api'], days: 14, notAfter: NOT_AFTER};
const sentryResult = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
const linkOf = (shortId) => `https://${ORG}.sentry.io/issues/${shortId}`;
const sentryItem = (n, over = {}) => ({shortId: `ACME-API-${n}`, title: `TimeoutError: upstream request ${n} exceeded`, culprit: 'app.handler',
  firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', occurrences: 100 - n, usersImpacted: 1, projectSlug: 'acme-api',
  status: 'unresolved', assignedTo: null, ...over});
const urlOf = (id) => `https://linear.app/acme-example/issue/${id}/fixture`;
const cutUrlOf = (id) => `https://linear.app/acme-example/issue/${id}`;
// an open issue in the team that holds a Sentry issue's link: list_issues finds it, get_issue reads it
const holder = (shortId, n, over = {}) => L.listItem({uuid: L.uuidOf(n), id: `ENG-${n}`, url: urlOf(`ENG-${n}`), teamId: TEAM,
  title: 'Something else', description: linkOf(shortId), statusType: 'started', createdAt: '2026-11-20T10:00:00Z', ...over});

let tmp;
// a store that is a day and more old (or `young`, an hour old), with nothing in it, unless `seed` writes earlier
// records at their own times
async function freshStore(seed = [], {young = false} = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 's-'));
  const at = (t) => openStore(dir, {clock: () => t});
  await (await at(T0 - (young ? 1 : 25) * HOUR)).withLock(async (tx) => {
    await tx.open('other-example/OPS-1', {kind: 'create', team: TEAM, issueId: null});
    await tx.close('other-example/OPS-1', {notMade: 'late'});
  });
  for (const r of seed) {
    await (await at(r.at)).withLock(async (tx) => {
      await tx.open(r.key, {kind: r.kind, team: TEAM, issueId: r.issueId == null ? null : r.issueId});
      if (r.made != null) await tx.close(r.key, {made: r.made});
    });
  }
  return dir;
}
// ch-access-linear's actions as its handlers build them, on that store and the row's clock
function realActions(dir, clock) {
  const deps = {...shippedDeps({dataDir: dir, clock}), scopes: makeScopes()};
  return {createIssue: makeCreateIssue(deps), addComment: makeAddComment(deps), pending: makePending(deps)};
}

// Linear's side. `holders`: the issues that hold a link, by Sentry short id. `over`: (tool, args, made) -> an answer to
// use instead, or undefined. A save gets the next readable id from ENG-90 and joins the read-back.
function linearSide({holders = {}, over = () => undefined} = {}) {
  const made = [];
  const all = () => Object.values(holders);
  return (tool, args) => {
    const o = over(tool, args, made);
    if (o !== undefined) return o;
    if (tool === 'get_team') return L.getTeamAnswer();
    if (tool === 'list_issues') {
      if (args.query === undefined) return L.listIssuesAnswer(made);
      const m = /^"https:\/\/[^/]+\/issues\/(.+)"$/.exec(args.query);
      return L.listIssuesAnswer(m != null && holders[m[1]] != null ? [holders[m[1]]] : []);
    }
    if (tool === 'get_issue') {
      const it = all().find((x) => x.uuid === args.id);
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

function standIn(items, linear, {clock = () => T0, frames = null} = {}) {
  const sentry = (tool, args) => {
    if (tool === 'find_organizations') return sentryResult({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null});
    if (tool === 'search_issues') return sentryResult({issues: items});
    return sentryResult({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}], exceptions: frames == null ? [] : [{type: 'Error', value: 'x', stacktrace: {frames}}]}});
  };
  return makeStandIn({sentry, linear, clock, partsDir: PARTS_DIR,
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}, ...(frames == null ? {} : {scenario: {githubRepos: 'acme-api=acme-example/api'}})}});
}
async function run(s, {dir, clock = () => T0}) {
  fakes.real = realActions(dir, clock);
  const {readPhase} = require('../lib/read');
  const {writePhase} = require('../lib/write');
  const r = await readPhase(s.ctx, input, {clock});
  s.writesFrom = s.calls.length;
  return checked(await writePhase(s.ctx, r, {notAfter: NOT_AFTER, clock, file: asBefore(r)}));
}
const strip = (out) => {
  for (const k of ['written', 'failed', 'drafted', 'mayHaveBeenMade', 'writtenEarlier']) out[k] = out[k].map(({text, ...e}) => e);
  return out;
};
// the write phase's Linear calls, in order, as tool names
const linearTools = (s) => s.calls.slice(s.writesFrom).filter((c) => c.remote === 'linear' && c.by === 'ch-access-linear').map((c) => c.tool);
const saves = (s) => s.calls.filter((c) => c.remote === 'linear' && (c.tool === 'save_issue' || c.tool === 'save_comment'));

test.before(() => {
  sentryClock.now = () => T0;
  linearClock.now = () => T0;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-pack-write-real-'));
});
test.after(() => {
  sentryClock.now = () => Date.now();
  linearClock.now = () => Date.now();
  fakes.reset();
  fs.rmSync(tmp, {recursive: true, force: true});
});
test.beforeEach(() => fakes.reset());

test('on ch-access-linear\'s own actions: two creates, then a comment on the issue holding the link, one write at a time; a second run lists them as earlier writes and writes nothing', async () => {
  const dir = await freshStore();
  const holders = {'ACME-API-2': holder('ACME-API-2', 41)};
  const s = standIn([sentryItem(1), sentryItem(2), sentryItem(3)], linearSide({holders}));
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind, w.identifier, w.url]), [
    ['ACME-API-1', 'create', 'ENG-90', urlOf('ENG-90')],
    ['ACME-API-2', 'comment', 'ENG-41', urlOf('ENG-41')],
    ['ACME-API-3', 'create', 'ENG-91', urlOf('ENG-91')]]);
  assert.deepStrictEqual([out.failed, out.drafted, out.mayHaveBeenMade, out.writtenEarlier], [[], [], [], []]);
  // each write's lookup of the team in the settings and its reads, then its save, before the next write's first call
  assert.deepStrictEqual(linearTools(s), [
    'get_team', 'list_issues', 'list_issues', 'save_issue',
    'get_team', 'list_issues', 'list_issues', 'save_issue',
    'get_team', 'list_issues', 'get_issue', 'list_comments', 'save_comment']);

  const later = () => T0 + HOUR;
  const s2 = standIn([sentryItem(1), sentryItem(2), sentryItem(3)], linearSide({holders}), {clock: later});
  const again = strip(await run(s2, {dir, clock: later}));
  assert.deepStrictEqual(again.writtenEarlier.map((w) => [w.shortId, w.kind, w.identifier, w.url, w.at]), [
    ['ACME-API-1', 'create', 'ENG-90', cutUrlOf('ENG-90'), T0],
    ['ACME-API-3', 'create', 'ENG-91', cutUrlOf('ENG-91'), T0],
    ['ACME-API-2', 'comment', 'ENG-41', cutUrlOf('ENG-41'), T0]]);   // (in the order they were made)
  assert.deepStrictEqual(saves(s2), []);
  assert.deepStrictEqual([again.written, again.failed, again.drafted, again.mayHaveBeenMade], [[], [], [], []]);
});

const isError = (status) => ({isError: true, content: [{type: 'text', text: JSON.stringify({status})}]});
const onSave = (answer) => (tool) => (tool === 'save_issue' ? answer : undefined);
const three = () => [sentryItem(1), sentryItem(2), sentryItem(3)];

test('Linear refuses the key (403) or rate-limits it (429): that write fails, and every later one is drafted without a call', async () => {
  for (const [status, why] of [[403, 'scope'], [429, 'rate']]) {
    const dir = await freshStore();
    let n = 0;
    const s = standIn(three(), linearSide({over: (tool) => (tool === 'save_issue' && ++n === 2 ? isError(status) : undefined)}));
    const out = strip(await run(s, {dir}));
    assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-1'], why);
    assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-2', kind: 'create', why}], why);
    assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-3', why: 'stopped'}], why);
    assert.strictEqual(saves(s).length, 2, why);
  }
});

test('a write\'s own lookup of the team in the settings gets another team: that write fails, and every later one is drafted without a call', async () => {
  const dir = await freshStore();
  let n = 0;
  // the read phase looks the team up before s.writesFrom is set; the second write's lookup answers another team
  const s = standIn(three(), linearSide({over: (tool) => (tool === 'get_team' && s.writesFrom !== undefined && ++n === 2
    ? L.getTeamAnswer({id: OTHER_TEAM, key: 'OPS'}) : undefined)}));
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-1']);
  assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-2', kind: 'create', why: 'teamUnread'}]);
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-3', why: 'stopped'}]);
  assert.strictEqual(saves(s).length, 1);
});

test('Linear makes the issue in another team: the write fails with that issue\'s own id and link, and the phase ends', async () => {
  const dir = await freshStore();
  const s = standIn([sentryItem(1), sentryItem(2)], linearSide({over: (tool, args) => (tool === 'save_issue'
    ? L.saveIssueAnswer({id: 'OPS-7', uuid: L.uuidOf(7), url: urlOf('OPS-7'), teamId: OTHER_TEAM, title: args.title, description: args.description})
    : undefined)}));
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-1', kind: 'create', why: 'team', linearId: L.uuidOf(7), identifier: 'OPS-7', url: urlOf('OPS-7'), teamId: OTHER_TEAM}]);
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-2', why: 'stopped'}]);
  assert.strictEqual(saves(s).length, 1);
});

test('Linear\'s answer to a save doesn\'t say what happened (an error, a dropped call, an answer outside its shape): it may have been made, and the phase ends', async () => {
  const odd = [isError(500), new Error('cut'), L.text({ok: true}), {content: []}];
  for (const [k, answer] of odd.entries()) {
    const dir = await freshStore();
    const s = standIn([sentryItem(1), sentryItem(2)], linearSide({over: onSave(answer)}));
    const out = strip(await run(s, {dir}));
    assert.deepStrictEqual(out.mayHaveBeenMade, [{shortId: 'ACME-API-1', kind: 'create', from: 'this'}], `case ${k}`);
    assert.deepStrictEqual([out.written, out.failed], [[], []], `case ${k}`);
    assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-2', why: 'stopped'}], `case ${k}`);
    assert.strictEqual(saves(s).length, 1, `case ${k}`);
  }
});

test('a write Linear\'s reads refuse for that issue alone fails with its class, and the next issue is still written', async () => {
  const cases = [
    ['create', 'unread', (tool, args) => (tool === 'list_issues' && args.query === `"${linkOf('ACME-API-1')}"` && box.s.writesFrom != null ? new Error('cut') : undefined)],
    ['create', 'dup', (tool, args) => (tool === 'list_issues' && args.query === `"${linkOf('ACME-API-1')}"` && box.s.writesFrom != null
      ? L.listIssuesAnswer([holder('ACME-API-1', 43)]) : undefined)],
    ['comment', 'unread', (tool) => (tool === 'get_issue' ? new Error('cut') : undefined)],
    ['comment', 'unread', (tool) => (tool === 'list_comments' ? new Error('cut') : undefined)],
    ['comment', 'team', (tool) => (tool === 'get_issue' ? L.getIssueAnswer(holder('ACME-API-1', 41, {teamId: OTHER_TEAM})) : undefined)],
    ['comment', 'notOpen', (tool) => (tool === 'get_issue' ? L.getIssueAnswer(holder('ACME-API-1', 41, {statusType: 'completed', completedAt: '2026-11-30T10:00:00.000Z'})) : undefined)]
  ];
  const box = {};
  for (const [kind, why, over] of cases) {
    const dir = await freshStore();
    const holders = kind === 'comment' ? {'ACME-API-1': holder('ACME-API-1', 41)} : {};
    const s = box.s = standIn([sentryItem(1), sentryItem(2)], linearSide({holders, over}));
    const out = strip(await run(s, {dir}));
    assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-1', kind, why}], `${kind} ${why}`);
    assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-2'], `${kind} ${why}`);
  }
});

test('the creates in the cap\'s window reach the cap in Linear\'s read-back: that create fails, later creates are drafted without a call, and a comment is still written', async () => {
  const dir = await freshStore();
  const back = Array.from({length: 20}, (_, i) => L.listItem({uuid: L.uuidOf(500 + i), id: `ENG-${500 + i}`, teamId: TEAM,
    description: linkOf(`ACME-API-${500 + i}`), createdAt: '2026-12-01T08:00:00.000Z'}));
  const holders = {'ACME-API-2': holder('ACME-API-2', 41)};
  const s = standIn(three(), linearSide({holders, over: (tool, args) => (tool === 'list_issues' && args.query === undefined ? L.listIssuesAnswer(back) : undefined)}));
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-1', kind: 'create', why: 'cap', cap: 'creates'}]);
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-2', 'comment']]);
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-3', why: 'capped'}]);
  assert.deepStrictEqual(saves(s).map((c) => c.tool), ['save_comment']);
});

test('this machine\'s creates in the team reach their limit, across Sentry organizations: that create fails, later creates are drafted without a call, and a comment later in the run is still written', async () => {
  // 60 creates this machine made in the team in the last day, each for another organization's Sentry issue
  const seed = Array.from({length: 60}, (_, i) => ({key: `other-example/OPS-${100 + i}`, kind: 'create', at: T0 - HOUR,
    made: {identifier: `ENG-${600 + i}`, linearId: L.uuidOf(600 + i), teamId: TEAM, url: urlOf(`ENG-${600 + i}`)}}));
  const dir = await freshStore(seed);
  const holders = {'ACME-API-2': holder('ACME-API-2', 41)};
  const s = standIn(three(), linearSide({holders}));
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-1', kind: 'create', why: 'cap', cap: 'teamCreates'}]);
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-2', 'comment']]);
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-3', why: 'capped'}]);
  assert.deepStrictEqual(saves(s).map((c) => c.tool), ['save_comment']);
  assert.deepStrictEqual(out.writtenEarlier, []);
  assert.deepStrictEqual(out.mayHaveBeenMade, []);
});

test('another organization\'s creates from this machine, fewer than the team\'s limit, don\'t count toward this organization\'s: its creates are written', async () => {
  // 25 creates this machine made in the team in the last day for another organization's Sentry issues: more than this
  // organization's 20, fewer than the machine's 60
  const seed = Array.from({length: 25}, (_, i) => ({key: `other-example/OPS-${100 + i}`, kind: 'create', at: T0 - HOUR,
    made: {identifier: `ENG-${600 + i}`, linearId: L.uuidOf(600 + i), teamId: TEAM, url: urlOf(`ENG-${600 + i}`)}}));
  const dir = await freshStore(seed);
  const holders = {'ACME-API-2': holder('ACME-API-2', 41)};
  const s = standIn(three(), linearSide({holders}));
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.failed, []);
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-1', 'create'], ['ACME-API-2', 'comment'], ['ACME-API-3', 'create']]);
  assert.deepStrictEqual(out.writtenEarlier, []);
});

test('Linear\'s answer gives the issue\'s readable id outside its shape, or a link naming another issue: the write counts, with no id or no link', async () => {
  const forms = [
    [{id: 'eng-90'}, null, null],
    [{url: urlOf('ENG-7')}, 'ENG-90', null]
  ];
  for (const [over, identifier, url] of forms) {
    const dir = await freshStore();
    const s = standIn([sentryItem(1)], linearSide({over: (tool, args) => (tool === 'save_issue'
      ? L.saveIssueAnswer({id: 'ENG-90', uuid: L.uuidOf(90), url: urlOf('ENG-90'), teamId: TEAM, title: args.title, description: args.description, ...over})
      : undefined)}));
    const out = strip(await run(s, {dir}));
    assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.identifier, w.url]), [['ACME-API-1', identifier, url]], JSON.stringify(over));
  }
});

test('a store less than 24 hours old: no comment is written and later comments are drafted without a call; creates are still written', async () => {
  const dir = await freshStore([], {young: true});
  const holders = {'ACME-API-2': holder('ACME-API-2', 41), 'ACME-API-4': holder('ACME-API-4', 42)};
  const s = standIn([1, 2, 3, 4].map((n) => sentryItem(n)), linearSide({holders}));
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-2', kind: 'comment', why: 'cap', cap: 'storeYoung'}]);
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-4', why: 'capped'}]);
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-1', 'create'], ['ACME-API-3', 'create']]);
  assert.deepStrictEqual(saves(s).map((c) => c.tool), ['save_issue', 'save_issue']);
});

test('a comment of the scenario\'s on that issue within the day, in Linear\'s comments: that comment isn\'t written, and the next issue\'s comment is', async () => {
  const dir = await freshStore();
  const holders = {'ACME-API-1': holder('ACME-API-1', 41), 'ACME-API-2': holder('ACME-API-2', 42)};
  const marked = L.comment({body: 'Added by countinghouse from Sentry\nearlier', createdAt: '2026-12-01T11:00:00.000Z'});
  const s = standIn([sentryItem(1), sentryItem(2)], linearSide({holders, over: (tool, args) => (tool === 'list_comments' && args.issueId === L.uuidOf(41) ? L.listCommentsAnswer([marked]) : undefined)}));
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-1', kind: 'comment', why: 'cap', cap: 'oneADay'}]);
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-2', 'comment']]);
});

test('an issue this machine created in the last day, matched again: its comment isn\'t written and its draft stays, and the next issue\'s comment is', async () => {
  const made = {identifier: 'ENG-41', linearId: L.uuidOf(41), teamId: TEAM, url: urlOf('ENG-41')};
  // the create counts whichever Sentry issue it was made for: this one's, or another's
  for (const key of [`${ORG}/ACME-API-1`, 'other-example/OPS-2']) {
    const dir = await freshStore([{key, kind: 'create', at: T0 - HOUR, made}]);
    const holders = {'ACME-API-1': holder('ACME-API-1', 41), 'ACME-API-2': holder('ACME-API-2', 42)};
    const s = standIn([sentryItem(1), sentryItem(2)], linearSide({holders}));
    const out = strip(await run(s, {dir}));
    assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-1', kind: 'comment', why: 'cap', cap: 'afterCreate'}], key);
    assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-2', 'comment']], key);
    assert.deepStrictEqual(out.mayHaveBeenMade, [], key);
    const issue = out.issues.find((i) => i.shortId === 'ACME-API-1');
    assert.ok(issue != null && issue.draft != null && issue.draft.kind === 'comment', `${key}: the comment's draft is in the answer`);
    // the earlier writes list this organization's own only
    assert.deepStrictEqual(out.writtenEarlier.map((w) => w.identifier), key === `${ORG}/ACME-API-1` ? ['ENG-41'] : [], `${key}: the earlier writes listed`);
  }
});

test('an earlier run\'s write that was started and never closed: it may have been made, it gets no new write, and the next issue is written', async () => {
  const dir = await freshStore([{key: `${ORG}/ACME-API-1`, kind: 'create', at: T0 - HOUR}]);
  const s = standIn([sentryItem(1), sentryItem(2)], linearSide());
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.mayHaveBeenMade, [{shortId: 'ACME-API-1', kind: 'create', from: 'earlier'}]);
  assert.deepStrictEqual(out.written.map((w) => w.shortId), ['ACME-API-2']);
  assert.strictEqual(saves(s).length, 1);
});

test('a store that can\'t be read: every write is drafted, and nothing reaches Linear\'s saves', async () => {
  const dir = await freshStore();
  fs.writeFileSync(path.join(dir, 'store.json'), '{"v": 2}');
  const s = standIn([sentryItem(1), sentryItem(2)], linearSide());
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-1', why: 'storeUnread'}, {shortId: 'ACME-API-2', why: 'storeUnread'}]);
  assert.deepStrictEqual([out.written, out.failed, out.mayHaveBeenMade], [[], [], []]);
  assert.deepStrictEqual(saves(s), []);
});

test('Linear\'s read-back of the day\'s creates can\'t be read: that create fails on the cap, and later creates are drafted without a call', async () => {
  const dir = await freshStore();
  const s = standIn([sentryItem(1), sentryItem(2)], linearSide({over: (tool, args) => (tool === 'list_issues' && args.query === undefined ? new Error('cut') : undefined)}));
  const out = strip(await run(s, {dir}));
  assert.deepStrictEqual(out.failed, [{shortId: 'ACME-API-1', kind: 'create', why: 'cap', cap: 'readBack'}]);
  assert.deepStrictEqual(out.drafted, [{shortId: 'ACME-API-2', why: 'capped'}]);
  assert.deepStrictEqual(saves(s), []);
});

// one run on a stack trace of this one frame, whose file has a commit: the one write's answer and what Linear was sent
async function runOnFrame(frame, over = {}) {
  const {FILE_COMMITS} = require('../lib/github');
  const s = standIn([sentryItem(1, over)], linearSide(), {frames: [{inApp: true, ...frame}]});
  const asked = [];
  const ctx = Object.create(s.ctx, {call: {value: async (address, args) => {
    if (address !== FILE_COMMITS) return s.ctx.call(address, args);
    asked.push(args.path);
    return {output: {commits: [{sha: 'a'.repeat(40), date: '2026-11-28T10:00:00Z', authorLogin: 'jdoe'}], more: false}};
  }}});
  const out = await run({...s, ctx, calls: s.calls}, {dir: await freshStore()});
  const sent = saves(s);
  return {out, asked, sent, lines: sent.length === 1 ? sent[0].args.description.split('\n') : []};
}
const deepPath = (n) => `src/${'part/'.repeat(120)}`.slice(0, n - 4).replace(/\/$/, 'x') + 'x.js';

test('a very long file path does not stop the issue from being created: with its function and line, and with a commit', async () => {
  for (const n of [300, 317, 400, 494, 500, 512]) {
    const {out, sent, lines} = await runOnFrame({filename: deepPath(n), function: 'f'.repeat(200), lineNo: 12345});
    assert.deepStrictEqual(out.failed, [], `${n} characters`);
    assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-1', 'create']], `${n} characters`);
    assert.strictEqual(sent.length, 1);
    assert.ok(lines.every((l) => l.length <= 500), `${n} characters: a line of ${Math.max(...lines.map((l) => l.length))}`);
    const shown = lines[lines.indexOf('In-app frames:') + 2];
    if (n <= 494) assert.strictEqual(shown, `${deepPath(n)}:12345`, `${n} characters: the path with its line number`);
    else if (n === 500) assert.ok(shown === deepPath(500) && shown.length === 500, 'the longest line: the path alone, whole');
    else assert.ok(shown.length <= 500 && shown.endsWith('\u2026'), `${n} characters: cut by the cleaning`);
  }
});

test('a secret in a path long enough to be cut: masked whole before any cut, so no part of it is in what is sent, answered or asked', async () => {
  const body = crypto.randomBytes(18).toString('hex');
  const token = ['gh', 'p_', body].join('');
  const room = 512 - token.length - 1;
  const at = (k) => { // the token from character k of a path of 512, a folder of its own
    const rest = deepPath(room);
    const cut = k === 0 ? 0 : rest.indexOf('/', k - 1) + 1;
    return `${rest.slice(0, cut)}${token}/${rest.slice(cut)}`;
  };
  const lineNo = Number.MAX_SAFE_INTEGER;
  // (the line number leaves 483 characters for the path: the rows put the token before, across and after the place a cut
  // to that length would fall, in a folder of its own and inside one long name)
  const rows = [['before the cut', at(0)], ['across the cut', at(4)], ['across the cut, a folder later', at(9)], ['after it', at(60)], ['in the middle', at(250)],
    ['at the path\'s end', `${deepPath(room)}/${token}`], ['at the start of one long name', `${token}-${'b'.repeat(room)}`],
    ['inside one long name, across the cut', `${'b'.repeat(14)}-${token}-${'b'.repeat(room - 16)}.`.slice(0, 512)], ['in a long name in a folder', `src/${token}-${'b'.repeat(room - 4)}`]];
  for (const [where, filename] of rows) {
    assert.ok(filename.length === 512 && filename.includes(token), `${where}: ${filename.length}`);
    const {out, asked, sent, lines} = await runOnFrame({filename, function: 'f', lineNo});
    const all = JSON.stringify([out, sent.map((c) => c.args), asked]);
    for (let k = 0; k + 6 <= body.length; k++) assert.ok(!all.includes(body.slice(k, k + 6)), `${where}: part of the secret is there`);
    assert.strictEqual(out.written.length, 1, where);
    // the line is the masked path, whole: the line number doesn't fit beside it
    assert.strictEqual(lines[lines.indexOf('In-app frames:') + 2], filename.replace(token, '<githubToken>'), where);
  }
});

// the assignee's line in the new issue, for this value from Sentry; `out` is the whole answer
async function runOnAssignee(assignedTo) {
  const {out, sent, lines} = await runOnFrame({filename: 'src/a.js', function: null, lineNo: 1}, {assignedTo});
  assert.strictEqual(sent.length, 1, JSON.stringify(assignedTo));
  return {said: lines.filter((l) => l.startsWith('Assigned in Sentry')), all: JSON.stringify([out, sent.map((c) => c.args)])};
}

test('the new issue says who the error is assigned to in Sentry when that is one plain word', async () => {
  for (const word of ['jdoe', 'backend-team', 'j.doe_2']) {
    const {said, all} = await runOnAssignee(word);
    assert.deepStrictEqual(said, [`Assigned in Sentry to ${word}.`]);
    assert.ok(all.includes(`"assignedTo":"${word}"`), 'the answer says it too');
  }
});

test('an assignee is named only when the cleaning leaves the value exactly as Sentry gave it: an address in any form is not', async () => {
  const beside = ['​', '‍', '⁠', '­', '﻿', '‮', '\u{e0061}', '\x1b[0m', '*', '_', '<b>', ' '];
  const values = ['Pat Example', 'jdoe ', ' jdoe', 'jdoe​', '​jdoe', '*jdoe*', '<b>jdoe</b>', 'jdoe\n', '#backend', null,
    '@jdoe', 'anna@example.invalid', 'anna-@mail', 'anna.@localhost', '@example.invalid', '<anna>@example.invalid', 'Anna <anna@example.invalid>', 'anna＠example.invalid',
    ...beside.flatMap((x) => [`anna${x}@example.invalid`, `anna@${x}example.invalid`, `anna-${x}@mail`, `anna-@${x}mail`])];
  for (const v of values) {
    const {said, all} = await runOnAssignee(v);
    assert.deepStrictEqual(said, [], JSON.stringify(v));
    assert.ok(all.includes('"assignedTo":null') && !/"assignedTo":"/.test(all) && !all.includes('Assigned in Sentry'), `${JSON.stringify(v)}: the answer names no one`);
    if (v != null && v.includes('@')) assert.ok(!/anna|example\.invalid|localhost/.test(all), `${JSON.stringify(v)}: no part of it`);
  }
});

// one run on an issue whose release's commit has one failed CI run with these jobs: the CI line in the new issue, and
// the whole answer with what Linear was sent. `over`: (address, args) -> an answer to use instead, or undefined.
const CI_COMMIT = 'b'.repeat(40);
async function runOnJobs(names, over = () => undefined) {
  const {LIST_RUNS, FAILED_JOBS} = require('../lib/ci');
  const {FILE_COMMITS} = require('../lib/github');
  const s = standIn([sentryItem(1)], linearSide(), {frames: [{inApp: true, filename: 'src/a.js', function: null, lineNo: 1}]});
  const ctx = Object.create(s.ctx, {call: {value: async (address, args) => {
    const o = over(address, args);
    if (o !== undefined) { if (o instanceof Error) throw o; return o; }
    if (address === FILE_COMMITS) return {output: {commits: [], more: false}};
    if (address === LIST_RUNS) return {output: {runs: [{runId: '7', conclusion: 'failure', commit: CI_COMMIT}]}};
    if (address === FAILED_JOBS) return {output: {jobs: names.map((name) => ({name}))}};
    const r = await s.ctx.call(address, args);
    if (address !== 'ch-access-sentry/sentryService.recentIssues') return r;
    return {...r, output: {...r.output, issues: r.output.issues.map((i) => ({...i, releaseCommit: CI_COMMIT}))}};
  }}});
  const out = await run({...s, ctx, calls: s.calls}, {dir: await freshStore()});
  const sent = saves(s);
  assert.deepStrictEqual([out.written.length, out.failed, sent.length], [1, [], 1], 'the issue is made');
  const said = sent[0].args.description.split('\n').filter((l) => l.includes('CI on that commit'));
  assert.strictEqual(said.length, 1);
  return {out, line: said[0], all: JSON.stringify([out, sent.map((c) => c.args)])};
}
const CI_FAILED = 'The latest event is from release `bbbbbbb`; CI on that commit failed';

test('a failed job\'s name is masked like the issue\'s other text, in the new issue and in the answer', async () => {
  const body = crypto.randomBytes(18).toString('hex');
  const token = ['gh', 'p_', body].join('');
  for (const [names, shown] of [
    [['build (linux)'], '`build (linux)`'],
    [['deploy anna@example.invalid'], '`deploy <email>`'],
    [['deploy anna​@example.invalid'], '`deploy <email>`'],
    [[`deploy ${token}`], '`deploy <githubToken>`'],
    [['deploy 10.1.2.3'], '`deploy <ipv4>`'],
    [['deploy anna@example.invalid', 'deploy ben@example.invalid', 'lint'], '`deploy <email>` and `lint`'],
    [['a@example.invalid 1', 'a@example.invalid 2', 'b@example.invalid 1', 'b@example.invalid 2', 'lint', 'build', 'e2e'], '`<email> 1`, `<email> 2`, `lint` and 2 more']
  ]) {
    const {line, all} = await runOnJobs(names);
    assert.strictEqual(line, `${CI_FAILED}: ${shown}.`);
    assert.ok(!/anna|ben@|example\.invalid|10\.1\.2\.3/.test(all), shown);
    for (let k = 0; k + 6 <= body.length; k++) assert.ok(!all.includes(body.slice(k, k + 6)), 'part of the secret is there');
  }
});

test('a failed job\'s name longer than the line shows, with a secret across the place it is cut: no part of the secret in the new issue or the answer', async () => {
  const body = crypto.randomBytes(18).toString('hex');
  const token = ['gh', 'p_', body].join('');
  for (let before = 55; before <= 105; before += 5) {
    for (const join of [' ', '-']) {
      const {line, all} = await runOnJobs([`${'x'.repeat(before - 1)}${join}${token} and ${'y'.repeat(60)}`]);
      for (let k = 0; k + 6 <= body.length; k++) assert.ok(!all.includes(body.slice(k, k + 6)), `at ${before}: part of the secret is there`);
      assert.ok(!all.includes(token.slice(0, 5)), `at ${before}`);
      assert.ok(line.startsWith(`${CI_FAILED}: \`xxxx`) && line.endsWith('…`.'), line);
    }
  }
});

test('failed jobs\' names that can\'t be cleaned are not shown: the new issue is made, and says no failed job could be named', async () => {
  // redact answers for Sentry's text, then fails on the job's name
  const over = (address, args) => (address === 'ch-step-redact/redactService.redact' && JSON.stringify(args).includes('deploy-the-thing') ? new Error('late') : undefined);
  const {line, all} = await runOnJobs(['deploy-the-thing'], over);
  assert.strictEqual(line, `${CI_FAILED}, and no failed job could be named.`);
  assert.ok(!all.includes('deploy-the-thing'));
});

// The pack's own issue, long enough that Linear's list cuts it (testing/linear-answers.js): a run two days later, when
// the store has forgotten the create, must know it, with the link on top as it is now and on the last line as it was
for (const [form, stored] of [['the link on top', (d) => d], ['the link on the last line, as 0.4.3 wrote it', (d) => `${d.split('\n').slice(2).join('\n')}\n${d.split('\n')[0]}`]]) {
  for (const [how, over, written, drafted] of [['still open: it gets the comment', {}, [['comment', 'ENG-90']], []],
    ['canceled by then: nothing is written', {statusType: 'canceled', canceledAt: new Date(T0 + HOUR).toISOString()}, [], ['closedMatch']]]) {
    test(`an issue this pack made, ${form}, two days later, ${how}, and no second one is made`, async () => {
      const dir = await freshStore();
      const frames = Array.from({length: 5}, (_, k) => ({filename: `src/checkout/payment/handlers/retry-with-backoff-${k}.js`, function: `sendTheRequestUpstreamAgain${k}`, lineNo: 10 + k, colNo: 1, inApp: true}));
      let mine = null;
      const linear = linearSide({over: (tool, args, made) => {
        if (made.length > 0) mine = {...made[0], description: stored(made[0].description), createdAt: new Date(T0).toISOString(), statusType: 'backlog', ...over};
        if (tool === 'list_issues' && mine !== null) return args.query === undefined ? L.listIssuesAnswer([]) : L.searchAnswer(args.query, [mine]);
        if (tool === 'get_issue' && mine !== null) return L.getIssueAnswer(mine);
        return undefined;
      }});
      const runAt = async (t) => {
        const clock = () => t;
        linearClock.now = clock;
        const s = standIn([sentryItem(1)], linear, {clock, frames});
        fakes.real = realActions(dir, clock);
        const r = await require('../lib/read').readPhase(s.ctx, {...input, notAfter: t + 37000}, {clock});
        return checked(await require('../lib/write').writePhase(s.ctx, r, {notAfter: t + 37000, clock, file: asBefore(r)}));
      };
      const first = await runAt(T0);
      assert.deepStrictEqual(first.written.map((w) => [w.kind, w.identifier]), [['create', 'ENG-90']]);
      const next = await runAt(T0 + 49 * HOUR);
      assert.ok(mine.description.length > 500, 'long enough to be cut');
      assert.strictEqual(mine.description.split('\n').findIndex((l) => l.startsWith('Sentry issue: ')) === 0, form === 'the link on top');
      assert.deepStrictEqual(next.written.map((w) => [w.kind, w.identifier]), written, JSON.stringify([next.failed, next.drafted]));
      assert.deepStrictEqual([next.failed, next.drafted.map((d) => d.why)], [[], drafted]);
    });
  }
}
test.afterEach(() => { linearClock.now = () => T0; });

test('a full name Sentry gives as the assignee never reaches what the filing tool writes or drafts (the look alone shows one)', async () => {
  const {said, all} = await runOnAssignee('Pat Example');
  assert.deepStrictEqual(said, []);
  assert.ok(!all.includes('Pat Example') && !/\bPat\b/.test(all), 'no part of the name in the answer or in what Linear was sent');
});
