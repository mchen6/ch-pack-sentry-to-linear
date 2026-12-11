'use strict';
// The write phase on ch-access-linear's own createIssue, addComment and pending (the installed part's lib, built as its
// handlers build them, on its store in a fresh directory per row and on the row's clock). Every outcome is reached
// from Linear's side: the routes answer the part's reads and writes, and a row changes one answer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeStandIn} = require('../testing/stand-in');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');
const fakes = require('./fixtures/write-fakes');
const {checked} = require('./fixtures/answer-schema');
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
      const m = /^https:\/\/[^/]+\/issues\/(.+)$/.exec(args.query);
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

function standIn(items, linear, {clock = () => T0} = {}) {
  const sentry = (tool, args) => {
    if (tool === 'find_organizations') return sentryResult({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null});
    if (tool === 'search_issues') return sentryResult({issues: items});
    return sentryResult({issue: {shortId: args.issueId}, event: {tags: [{key: 'level', value: 'error'}], exceptions: []}});
  };
  return makeStandIn({sentry, linear, clock, partsDir: PARTS_DIR,
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
}
async function run(s, {dir, clock = () => T0}) {
  fakes.real = realActions(dir, clock);
  const {readPhase} = require('../lib/read');
  const {writePhase} = require('../lib/write');
  const r = await readPhase(s.ctx, input, {clock});
  s.writesFrom = s.calls.length;
  return checked(await writePhase(s.ctx, r, {notAfter: NOT_AFTER, clock}));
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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-pack-write-real-'));
});
test.after(() => {
  sentryClock.now = () => Date.now();
  fakes.reset();
  fs.rmSync(tmp, {recursive: true, force: true});
});
test.beforeEach(() => fakes.reset());

test('on ch-access-linear\'s own actions: a create, a comment on the issue holding the link, and a create, one write at a time; a second run lists them as earlier writes and writes nothing', async () => {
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
    'get_team', 'list_issues', 'get_issue', 'list_comments', 'save_comment',
    'get_team', 'list_issues', 'list_issues', 'save_issue']);

  const later = () => T0 + HOUR;
  const s2 = standIn([sentryItem(1), sentryItem(2), sentryItem(3)], linearSide({holders}), {clock: later});
  const again = strip(await run(s2, {dir, clock: later}));
  assert.deepStrictEqual(again.writtenEarlier.map((w) => [w.shortId, w.kind, w.identifier, w.url, w.at]), [
    ['ACME-API-1', 'create', 'ENG-90', cutUrlOf('ENG-90'), T0],
    ['ACME-API-2', 'comment', 'ENG-41', cutUrlOf('ENG-41'), T0],
    ['ACME-API-3', 'create', 'ENG-91', cutUrlOf('ENG-91'), T0]]);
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
    ['create', 'unread', (tool, args) => (tool === 'list_issues' && args.query === linkOf('ACME-API-1') && box.s.writesFrom != null ? new Error('cut') : undefined)],
    ['create', 'dup', (tool, args) => (tool === 'list_issues' && args.query === linkOf('ACME-API-1') && box.s.writesFrom != null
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
