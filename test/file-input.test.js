'use strict';
// The filing tool creates only the issues the user names (Matt's decision, 12-17): `file`, the short ids the user chose
// after seeing the look's answer or the drafts. Without it, no path creates: every new issue is drafted, and a comment on a definite match
// goes on as before. With it, only a named issue the run listed and decided can be created; a named one already
// definitely filed gets its comment, never a second issue; a named one the run didn't list, couldn't read or couldn't
// decide is never created, and is said in notFiled. On ch-access-linear's own write actions and store, as
// test/write-real.test.js runs them: Linear's side records every save_issue, and a save outside the named ids fails
// the row.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeStandIn} = require('../testing/stand-in');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');
const linearClock = require('@countinghouse/ch-access-linear/lib/clock');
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
const HOUR = 3600 * 1000;
const T0 = Date.parse('2026-12-01T12:00:00Z');
const NOT_AFTER = T0 + 37000;
const sentryResult = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
const linkOf = (shortId) => `https://${ORG}.sentry.io/issues/${shortId}`;
const sentryItem = (n, over = {}) => ({shortId: `ACME-API-${n}`, title: `TimeoutError: upstream request ${n} exceeded`, culprit: 'app.handler',
  firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', occurrences: 100 - n, usersImpacted: 1, projectSlug: 'acme-api',
  status: 'unresolved', assignedTo: null, ...over});
const urlOf = (id) => `https://linear.app/acme-example/issue/${id}/fixture`;
const holder = (shortId, n, over = {}) => L.listItem({uuid: L.uuidOf(n), id: `ENG-${n}`, url: urlOf(`ENG-${n}`), teamId: TEAM,
  title: 'Something else', description: linkOf(shortId), statusType: 'started', createdAt: '2026-11-20T10:00:00Z', ...over});

let tmp;
async function freshStore(seed = []) {
  const dir = fs.mkdtempSync(path.join(tmp, 's-'));
  const at = (t) => openStore(dir, {clock: () => t});
  await (await at(T0 - 25 * HOUR)).withLock(async (tx) => {
    await tx.open('other-example/OPS-1', {kind: 'create', team: TEAM, issueId: null});
    await tx.close('other-example/OPS-1', {notMade: 'late'});
  });
  for (const r of seed) {
    await (await at(r.at)).withLock(async (tx) => {
      await tx.open(r.key, {kind: r.kind, team: TEAM, issueId: null});
    });
  }
  return dir;
}
function realActions(dir, clock) {
  const deps = {...shippedDeps({dataDir: dir, clock}), scopes: makeScopes()};
  return {createIssue: makeCreateIssue(deps), addComment: makeAddComment(deps), pending: makePending(deps)};
}

// The issues of every row: 1 new (no match, no possible), 2 an open match (a comment), 3 a closed match Sentry has seen
// since (a create naming it), 4 a closed match not seen since (drafted), 5 a possible match (by its short id in a title),
// 6 a match that can't be decided (the link's list is cut with no cursor), 7 an issue Sentry listed but couldn't read.
const ITEMS = [1, 2, 3, 4, 5, 6, 7].map((n) => sentryItem(n));
const HOLDERS = {
  'ACME-API-2': holder('ACME-API-2', 2),
  'ACME-API-3': holder('ACME-API-3', 3, {statusType: 'completed', completedAt: '2026-11-25T10:00:00.000Z'}),
  'ACME-API-4': holder('ACME-API-4', 4, {statusType: 'completed', completedAt: '2026-12-01T11:00:00.000Z'})
};
const CREATING = ['ACME-API-1', 'ACME-API-3', 'ACME-API-5'];

// Linear's side: the holders by link, a possible for issue 5, a cut list for issue 6; every save_issue recorded, and
// every save_comment by the short id of the issue it is on (comments); named: with it, any save for an id not named fails
function linearSide(saves, {comments = [], named = null, unnamed = []} = {}) {
  const made = [];
  return (tool, args) => {
    if (tool === 'get_team') return L.getTeamAnswer();
    if (tool === 'list_issues') {
      if (args.query === undefined) return L.listIssuesAnswer(made);
      const m = /^"https:\/\/[^/]+\/issues\/(.+)"$/.exec(args.query);
      if (m != null && m[1] === 'ACME-API-6') return L.text({issues: [], hasNextPage: true});
      if (m != null) return L.listIssuesAnswer(HOLDERS[m[1]] != null ? [HOLDERS[m[1]]] : []);
      if (args.query.startsWith('ACME-API-5 ')) return L.listIssuesAnswer([L.listItem({uuid: L.uuidOf(55), id: 'ENG-55', teamId: TEAM, title: 'Timeouts again (ACME-API-5)', description: 'no link', statusType: 'started'})]);
      return L.listIssuesAnswer([]);
    }
    if (tool === 'get_issue') {
      const it = Object.values(HOLDERS).find((x) => x.uuid === args.id);
      return it == null ? new Error('no such issue') : L.getIssueAnswer(it);
    }
    if (tool === 'list_comments') return L.listCommentsAnswer([]);
    if (tool === 'save_issue') {
      const shortId = (/Sentry issue: https:\/\/[^/]+\/issues\/([A-Z0-9-]+)/.exec(args.description) || [])[1] || null;
      saves.push(shortId);
      if (named != null && !named.includes(shortId)) { unnamed.push(['save_issue', shortId]); return new Error('a save for an id not named'); }
      const k = 90 + made.length;
      const it = L.savedIssue({id: `ENG-${k}`, uuid: L.uuidOf(k), url: urlOf(`ENG-${k}`), teamId: args.team, title: args.title, description: args.description});
      made.push(L.listItem({...it, attachments: undefined, documents: undefined}));
      return L.text(it);
    }
    if (tool === 'save_comment') {
      const on = Object.entries(HOLDERS).find(([, x]) => x.uuid === args.issueId);
      const shortId = on != null ? on[0] : null;
      comments.push(shortId);
      if (named != null && !named.includes(shortId)) { unnamed.push(['save_comment', shortId]); return new Error('a comment for an id not named'); }
      return L.saveCommentAnswer({id: L.uuidOf(800 + made.length), body: args.body});
    }
    return new Error(`no route for ${tool}`);
  };
}
function standIn(saves, items = ITEMS, side = {}) {
  const sentry = (tool, args) => {
    if (tool === 'find_organizations') return sentryResult({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null});
    if (tool === 'search_issues') return sentryResult({issues: items});
    if (args.issueId === 'ACME-API-7') return {isError: true, content: [{type: 'text', text: 'Internal Error'}]};
    return sentryResult({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}], exceptions: []}});
  };
  return makeStandIn({sentry, linear: linearSide(saves, side), clock: () => T0, partsDir: PARTS_DIR,
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
}
async function run({file, seed = [], clock = () => T0, items, strict = false} = {}) {
  const saves = [];
  const comments = [];
  const unnamed = [];
  const s = standIn(saves, items, {comments, unnamed, named: strict && file !== undefined ? file : null});
  const dir = await freshStore(seed);
  fakes.real = realActions(dir, clock);
  const {readPhase} = require('../lib/read');
  const {writePhase} = require('../lib/write');
  const r = await readPhase(s.ctx, {projects: ['acme-api'], days: 14, notAfter: NOT_AFTER}, {clock});
  const out = checked(await writePhase(s.ctx, r, {notAfter: NOT_AFTER, clock, ...(file === undefined ? {} : {file})}));
  return {out, saves, s, comments, unnamed};
}
const bare = (list) => list.map(({text, ...e}) => e);
const whyOf = (out) => Object.fromEntries(out.drafted.map((d) => [d.shortId, d.why]));

test.before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-file-'));
  sentryClock.now = () => T0; linearClock.now = () => T0;
});
test.after(() => {
  sentryClock.now = () => Date.now(); linearClock.now = () => Date.now(); fakes.reset();
  fs.rmSync(tmp, {recursive: true, force: true});
});
test.beforeEach(() => fakes.reset());

test('without file, no path creates: the new, the seen-again and the possible are drafted, the open match still gets its comment', async () => {
  for (const seed of [[], [{key: `${ORG}/ACME-API-9`, kind: 'create', at: T0 - HOUR}]]) {
    const {out, saves, s, comments} = await run({seed});
    assert.deepStrictEqual(saves, [], 'no save_issue at all');
    assert.deepStrictEqual(comments, ['ACME-API-2'], 'the open match gets its comment, as before');
    assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-2', 'comment']]);
    assert.deepStrictEqual(whyOf(out), {'ACME-API-1': 'notNamed', 'ACME-API-3': 'notNamed', 'ACME-API-4': 'closedMatch', 'ACME-API-5': 'possibleMatch'});
    assert.deepStrictEqual(out.notFiled, []);
    assert.ok(!s.calls.some((c) => c.remote === 'ch-access-linear/linearService.createIssue'), 'createIssue is never called');
  }
});

test('without file, past the cutoff too: nothing is created, and the new ones are drafted as not named, not as late', async () => {
  let t = T0;
  const {out, saves} = await run({clock: () => (t += 1000)});
  assert.deepStrictEqual(saves, []);
  for (const id of ['ACME-API-1', 'ACME-API-3']) assert.strictEqual(whyOf(out)[id], 'notNamed', id);
});

// (Matt, 12-17: a run with file writes only for the named ids, comments included; one without it comments as before)
test('with file, only the named issues are written: the named ones the run decided are created, an open match not named is drafted, not commented', async () => {
  const {out, saves, comments, unnamed} = await run({file: ['ACME-API-1'], strict: true});
  assert.deepStrictEqual(unnamed, [], 'no save_issue or save_comment for an id not named');
  assert.deepStrictEqual(saves, ['ACME-API-1']);
  assert.deepStrictEqual(comments, []);
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-1', 'create']]);
  assert.deepStrictEqual(whyOf(out), {'ACME-API-2': 'commentNotNamed', 'ACME-API-3': 'notNamed', 'ACME-API-4': 'closedMatch', 'ACME-API-5': 'possibleMatch'});
  const line = out.drafted.find((d) => d.shortId === 'ACME-API-2').text;
  assert.strictEqual(line, `Drafted: this run was given other issues to file, so it didn't add this comment to ENG-2 https://linear.app/acme-example/issue/ENG-2. To add it, name its short id in the file input, or run again without it.`);
  // (said once in the summary, only when file is given)
  const SAID = 'Comments are added only to the named issues when the file input is given.';
  assert.strictEqual(out.summary.split(SAID).length - 1, 1, out.summary);
  const without = await run({});
  assert.ok(!without.out.summary.includes(SAID), without.out.summary);
  // (business, 12-17: said only when a comment was drafted as not named; given file with the open match named, it isn't)
  const allNamed = await run({file: ['ACME-API-1', 'ACME-API-2']});
  assert.ok(!allNamed.out.drafted.some((d) => d.why === 'commentNotNamed'));
  assert.ok(!allNamed.out.summary.includes(SAID), allNamed.out.summary);
  const both = await run({file: ['ACME-API-3', 'ACME-API-1']});
  assert.deepStrictEqual(both.saves.sort(), ['ACME-API-1', 'ACME-API-3'], 'a closed match seen again is created when named');
});

test('a named possible match is created once, with the possible match it passes over; the draft names that match', async () => {
  const {out, saves, s, unnamed} = await run({file: ['ACME-API-5'], strict: true});
  assert.deepStrictEqual(unnamed, []);
  assert.deepStrictEqual(saves, ['ACME-API-5']);
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-5', 'create']]);
  const call = s.calls.find((c) => c.remote === 'ch-access-linear/linearService.createIssue');
  assert.strictEqual(call.args.passedOver, 'ENG-55', 'it goes with the possible match it passes over');
  const sent = s.calls.find((c) => c.remote === 'linear' && c.tool === 'save_issue').args.description;
  assert.ok(sent.split('\n').includes('This may be the same as Linear issue ENG-55.'), sent);
});

test('a named issue already filed is never filed again: a named open match gets its comment, a closed one not seen since stays a draft', async () => {
  const {out, saves, comments, unnamed} = await run({file: ['ACME-API-2', 'ACME-API-4'], strict: true});
  assert.deepStrictEqual(unnamed, []);
  assert.deepStrictEqual(saves, []);
  assert.deepStrictEqual(comments, ['ACME-API-2']);
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind]), [['ACME-API-2', 'comment']]);
  assert.strictEqual(whyOf(out)['ACME-API-4'], 'closedMatch');
  assert.deepStrictEqual(out.notFiled, []);
});

test('a named issue the run didn\'t list, couldn\'t read or couldn\'t decide is never created, and is said in notFiled', async () => {
  const {out, saves} = await run({file: ['ACME-API-6', 'ACME-API-7', 'ACME-API-99']});
  assert.deepStrictEqual(saves, []);
  assert.deepStrictEqual(bare(out.notFiled), [{shortId: 'ACME-API-6', why: 'undecided'}, {shortId: 'ACME-API-7', why: 'notChecked'}, {shortId: 'ACME-API-99', why: 'notInRun'}]);
  for (const n of out.notFiled) assert.ok(typeof n.text === 'string' && n.text.length > 0, n.shortId);
});

test('a named issue with its own write not known to have finished follows the store as before: no create, said as may have been made', async () => {
  const {out, saves} = await run({file: ['ACME-API-1'], seed: [{key: `${ORG}/ACME-API-1`, kind: 'create', at: T0 - HOUR}]});
  assert.deepStrictEqual(saves, []);
  assert.deepStrictEqual(bare(out.mayHaveBeenMade), [{shortId: 'ACME-API-1', kind: 'create', from: 'earlier'}]);
  assert.ok(!out.written.some((w) => w.shortId === 'ACME-API-1'));
});

test('the file input: 1 to 10 different Sentry short ids; anything else is refused before any call', async () => {
  const look = require('../handlers/reportService/sentry_to_linear');
  const ids = (n) => Array.from({length: n}, (_, k) => `ACME-API-${k + 1}`);
  for (const file of [[], ids(11), ['ACME-API-1', 'ACME-API-1'], ['acme-api-1'], ['ACME-API-1', 7], 'ACME-API-1', null, [['ACME-API-1']]]) {
    const saves = [];
    const s = standIn(saves);
    await assert.rejects(look({projects: ['acme-api'], file}, s.ctx), (e) => e.code === 'INPUT_REJECTED' && e.kind === 'caller'
      && e.message === 'INPUT_REJECTED: file must be 1 to 10 different Sentry short ids, as Sentry shows them (PROJECT-1A2)', JSON.stringify(file));
    assert.strictEqual(s.calls.length, 0, JSON.stringify(file));
  }
});

// the full set the guarantee covers, once more by name: whatever the store holds and whatever Linear answers, a save
// is only ever of a named id
test('every save_issue is of a named id, whichever subset of the creating issues is named', async () => {
  const subsets = [[], ['ACME-API-1'], ['ACME-API-3'], ['ACME-API-1', 'ACME-API-3']];
  for (const named of subsets) {
    const {saves} = await run(named.length === 0 ? {} : {file: named});
    assert.ok(saves.every((id) => named.includes(id)), `${JSON.stringify(named)}: ${JSON.stringify(saves)}`);
    for (const id of named) assert.ok(saves.includes(id), `${id} named and created`);
    assert.ok(CREATING.every((id) => named.includes(id) || !saves.includes(id)));
  }
});

// more, in the filing tool's answer: one sentence when Sentry's search gave an 11th issue, nothing when not, and a search
// not made keeps its own words (business's words pending, 12-17)
const MORE = 'Sentry\'s search gave more than 10 issues: only its 10 most frequent were taken, and the rest weren\'t read.';
const count = (s, part) => s.split(part).length - 1;

test('more: an 11th issue from Sentry\'s search is said once in the summary, with nothing created (d)', async () => {
  const {out, saves} = await run({items: Array.from({length: 11}, (_, k) => sentryItem(k + 1))});
  assert.strictEqual(out.more, true);
  assert.strictEqual(count(out.summary, MORE), 1, out.summary);
  assert.deepStrictEqual(saves, []);
});

test('more false with 10 issues: no sentence about the rest, and nothing saying these are all (c)', async () => {
  const {out} = await run({items: Array.from({length: 10}, (_, k) => sentryItem(k + 1))});
  assert.strictEqual(out.more, false);
  assert.ok(!out.summary.includes('Sentry\'s search gave more') && !/\ball\b|these are the/i.test(out.summary), out.summary);
});

test('the summary\'s words for more and for a search not made (a, b)', () => {
  const {summaryText, NOT_SEARCHED} = require('../lib/texts');
  assert.strictEqual(summaryText([], 0, [], {deadlineHit: true}), NOT_SEARCHED);
  assert.ok(!summaryText([], 0, [], {deadlineHit: true}).includes(MORE));
  const rows = [{category: 'none', outcome: 'drafted'}];
  const s = summaryText(rows, 1, [], {deadlineHit: true, more: true});
  assert.strictEqual(count(s, MORE), 1, s);
  assert.ok(!summaryText(rows, 0, [], {more: false}).includes(MORE));
});
