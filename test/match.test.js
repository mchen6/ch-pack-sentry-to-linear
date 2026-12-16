'use strict';
// lib/match.js: the link is the short-id form Sentry gives.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const FILE = path.join(__dirname, '..', 'lib', 'match.js');
const {matchOf, OPEN, holdsLink, holderOf, isCut, needsText} = require(FILE);

const TEAM = '0b9f6c1e-2d4a-4c3b-9e8f-1a2b3c4d5e6f';
const OTHER = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const LINK = 'https://acme-example.sentry.io/issues/ACME-API-1A';
const LAST_SEEN = '2026-12-09T00:00:00.000Z';
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const item = (extra = {}) => ({uuid: uuid(), id: `ENG-${n}`, teamId: TEAM, title: 'a person wrote this', description: `Sentry issue: ${LINK}`,
  statusType: 'backlog', createdAt: '2026-12-01T00:00:00.000Z', completedAt: null, canceledAt: null, archivedAt: null, ...extra});
const done = (items) => ({complete: true, items});
const run = (items, extra = {}) => matchOf(done(items), {link: LINK, team: TEAM, lastSeen: LAST_SEEN, ...extra});

test('an unread list (a failed or truncated search) is unread: no write', () => {
  assert.deepStrictEqual(matchOf({complete: false, why: 'bound'}, {link: LINK, team: TEAM, lastSeen: LAST_SEEN}), {kind: 'unread'});
  assert.deepStrictEqual(matchOf(null, {link: LINK, team: TEAM, lastSeen: LAST_SEEN}), {kind: 'unread'});
  assert.deepStrictEqual(matchOf({complete: true, items: 'x'}, {link: LINK, team: TEAM, lastSeen: LAST_SEEN}), {kind: 'unread'});
});

test('no holder of the team: none, a create may go ahead', () => {
  assert.deepStrictEqual(run([]), {kind: 'none', dropped: {shape: 0, team: 0}});
  assert.deepStrictEqual(run([item({description: 'nothing here'})]), {kind: 'none', dropped: {shape: 0, team: 0}});
});

test('one open holder: open, and the match carries ids, state and times only', () => {
  const i = item();
  const r = run([i]);
  assert.strictEqual(r.kind, 'open');
  assert.deepStrictEqual(r.match, {uuid: i.uuid, id: i.id, state: 'backlog', createdAt: '2026-12-01T00:00:00.000Z', closedAt: null});
  assert.deepStrictEqual(r.others, []);
  assert.ok(!JSON.stringify(r).includes('a person wrote this') && !JSON.stringify(r).includes('Sentry issue'), 'no Linear text leaves');
});

test('every open state type is open', () => {
  assert.deepStrictEqual(OPEN, ['triage', 'backlog', 'unstarted', 'started']);
  for (const t of OPEN) assert.strictEqual(run([item({statusType: t})]).kind, 'open', t);
});

test("the link as Linear stores it still holds (bare, [url](url), <url>, the measured [url](<url>), and followed by / . , ? # or a space)", () => {
  for (const d of [LINK, `[${LINK}](${LINK})`, `<${LINK}>`, `Sentry issue: [${LINK}](<${LINK}>)`, `x\n${LINK}\ny`, `${LINK}/`, `${LINK}/events/`,
    `see ${LINK}.`, `${LINK}, again`, `${LINK} x`, `${LINK}?project=7`, `${LINK}#activity`, `https://acme-example.sentry.io/issues/ACME-API-1AB and ${LINK}`]) {
    assert.strictEqual(run([item({description: d})]).kind, 'open', d);
  }
});

test("near links never hold (another short id, a LONGER one that starts with ours, the case, scheme and org)", () => {
  for (const d of ['https://acme-example.sentry.io/issues/ACME-API-1B', 'https://acme-example.sentry.io/issues/ACME-API-1AB', 'https://acme-example.sentry.io/issues/ACME-API-1A2',
    'https://acme-example.sentry.io/issues/ACME-API-1A-2', 'https://acme-example.sentry.io/issues/ACME-API-1A_X', 'https://acme-example.sentry.io/issues/ACME-API-1',
    'https://other-example.sentry.io/issues/ACME-API-1A', 'https://acme-example2.sentry.io/issues/ACME-API-1A', 'https://xacme-example.sentry.io/issues/ACME-API-1A', 'https://x-acme-example.sentry.io/issues/ACME-API-1A', 'https://acme-example.sentry.io.evil.invalid/issues/ACME-API-1A',
    'http://acme-example.sentry.io/issues/ACME-API-1A', 'https://acme-example.sentry.io/issues/acme-api-1a', 'HTTPS://ACME-EXAMPLE.SENTRY.IO/ISSUES/ACME-API-1A',
    'https://acme-example.sentry.io/issues/4521/']) {
    assert.deepStrictEqual(run([item({description: d})]), {kind: 'none', dropped: {shape: 0, team: 0}}, d);
  }
});

test('another team: dropped, counted apart, never a match', () => {
  assert.deepStrictEqual(run([item({teamId: OTHER})]), {kind: 'none', dropped: {shape: 0, team: 1}});
  assert.deepStrictEqual(run([item({teamId: undefined})]), {kind: 'none', dropped: {shape: 0, team: 1}});
  assert.strictEqual(run([item({teamId: TEAM.toUpperCase()})]).kind, 'open', 'uuids compared lower-cased');
});

test('a shape that is not an issue: dropped, counted apart', () => {
  assert.deepStrictEqual(run([null, 'x', [], item({uuid: 'ENG-1'}), item({uuid: undefined})]), {kind: 'none', dropped: {shape: 5, team: 0}});
});

test('several open holders: the oldest open is the match; the rest are others', () => {
  const a = item({createdAt: '2026-12-03T00:00:00.000Z'});
  const b = item({createdAt: '2026-12-02T00:00:00.000Z'});
  const c = item({statusType: 'canceled', canceledAt: '2026-12-04T00:00:00.000Z'});
  const r = run([a, b, c]);
  assert.strictEqual(r.kind, 'open');
  assert.strictEqual(r.match.uuid, b.uuid);
  assert.deepStrictEqual(r.others.map((o) => o.uuid), [a.uuid, c.uuid]);
});

test('two open holders with the same createdAt: unclear (tie)', () => {
  assert.deepStrictEqual(run([item(), item()]), {kind: 'unclear', why: 'tie', dropped: {shape: 0, team: 0}});
});

test('an open holder with no readable createdAt: unclear', () => {
  for (const createdAt of [undefined, null, 'yesterday', '']) {
    assert.deepStrictEqual(run([item({createdAt})]), {kind: 'unclear', why: 'createdAt', dropped: {shape: 0, team: 0}}, String(createdAt));
  }
});

test('none open, completed before lastSeen: seenAgain (a create naming it)', () => {
  const i = item({statusType: 'completed', completedAt: '2026-12-05T00:00:00.000Z'});
  const r = run([i]);
  assert.strictEqual(r.kind, 'seenAgain');
  assert.deepStrictEqual(r.match, {uuid: i.uuid, id: i.id, state: 'completed', createdAt: '2026-12-01T00:00:00.000Z', closedAt: '2026-12-05T00:00:00.000Z'});
});

test('none open, completed at or after lastSeen: closed, nothing written', () => {
  assert.strictEqual(run([item({statusType: 'completed', completedAt: LAST_SEEN})]).kind, 'closed');
  assert.strictEqual(run([item({statusType: 'completed', completedAt: '2026-12-10T00:00:00.000Z'})]).kind, 'closed');
});

test('completed with completedAt missing: unclear (A)', () => {
  assert.deepStrictEqual(run([item({statusType: 'completed', completedAt: null})]), {kind: 'unclear', why: 'closedAt', dropped: {shape: 0, team: 0}});
});

test("completed and decisive, but lastSeen unreadable: unclear", () => {
  assert.deepStrictEqual(run([item({statusType: 'completed', completedAt: '2026-12-05T00:00:00.000Z'})], {lastSeen: 'soon'}),
    {kind: 'unclear', why: 'lastSeen', dropped: {shape: 0, team: 0}});
});

test('canceled and duplicate: closed, nothing written, their closing time canceledAt', () => {
  for (const t of ['canceled', 'duplicate']) {
    const r = run([item({statusType: t, canceledAt: '2026-12-06T00:00:00.000Z'})]);
    assert.strictEqual(r.kind, 'closed', t);
    assert.strictEqual(r.match.state, t);
    assert.strictEqual(r.match.closedAt, '2026-12-06T00:00:00.000Z');
  }
});

test('archivedAt set on an otherwise open item: archived wins, closed (A)', () => {
  const r = run([item({archivedAt: '2026-12-07T00:00:00.000Z'})]);
  assert.strictEqual(r.kind, 'closed');
  assert.strictEqual(r.match.state, 'archived');
  assert.strictEqual(r.match.closedAt, '2026-12-07T00:00:00.000Z');
});

test('statusType missing or unknown: an unknown state, closed, never open (A)', () => {
  for (const statusType of [undefined, null, 'paused', 'Backlog']) {
    const r = run([item({statusType})]);
    assert.strictEqual(r.kind, 'closed', String(statusType));
    assert.strictEqual(r.match.state, 'unknown', 'no Linear text passes as a state');
  }
});

test('several closed: the most recently closed decides', () => {
  const old = item({statusType: 'completed', completedAt: '2026-12-02T00:00:00.000Z'});
  const late = item({statusType: 'canceled', canceledAt: '2026-12-08T00:00:00.000Z'});
  const r = run([old, late]);
  assert.strictEqual(r.kind, 'closed', 'the canceled one is the latest: nothing written, though the completed one was seen again');
  assert.strictEqual(r.match.uuid, late.uuid);
  assert.deepStrictEqual(r.others.map((o) => o.uuid), [old.uuid]);
  const r2 = run([item({statusType: 'canceled', canceledAt: '2026-12-02T00:00:00.000Z'}), item({statusType: 'completed', completedAt: '2026-12-08T00:00:00.000Z'})]);
  assert.strictEqual(r2.kind, 'seenAgain');
});

test('several closed with one closing time unreadable, or a tie: unclear', () => {
  assert.strictEqual(run([item({statusType: 'canceled', canceledAt: null}), item({statusType: 'canceled', canceledAt: '2026-12-08T00:00:00.000Z'})]).why, 'closedAt');
  assert.strictEqual(run([item({statusType: 'canceled', canceledAt: '2026-12-08T00:00:00.000Z'}), item({statusType: 'duplicate', canceledAt: '2026-12-08T00:00:00.000Z'})]).why, 'tie');
});

test('the readable id is passed only in its shape, else null', () => {
  assert.strictEqual(run([item({id: 'not an id <x>'})]).match.id, null);
});

test('holdsLink: a plain, case-sensitive substring of the description', () => {
  assert.strictEqual(holdsLink({description: `see ${LINK}`}, LINK), true);
  assert.strictEqual(holdsLink({description: LINK.toUpperCase()}, LINK), false);
  assert.strictEqual(holdsLink({}, LINK), false);
  assert.strictEqual(holdsLink({description: 5}, LINK), false);
  assert.strictEqual(holdsLink(null, LINK), false);
});

test('holderOf: the one-item rule addComment checks get_issue with', () => {
  assert.deepStrictEqual(holderOf(item(), {link: LINK, team: TEAM}), {holder: true, state: 'backlog', closedAt: null});
  assert.deepStrictEqual(holderOf(item({teamId: OTHER}), {link: LINK, team: TEAM}), {holder: false});
  assert.deepStrictEqual(holderOf(item({description: 'x'}), {link: LINK, team: TEAM}), {holder: false});
  assert.deepStrictEqual(holderOf(item({statusType: 'canceled', canceledAt: '2026-12-06T00:00:00.000Z'}), {link: LINK, team: TEAM}),
    {holder: true, state: 'canceled', closedAt: '2026-12-06T00:00:00.000Z'});
  assert.deepStrictEqual(holderOf('x', {link: LINK, team: TEAM}), {holder: false});
});

test('a link or team the caller got wrong is thrown, never matched', () => {
  for (const link of ['https://acme-example.sentry.io/issues/x/', 'https://acme-example.sentry.io/issues/4521/', 'https://acme-example.sentry.io/issues/4521',
    `${'https://acme-example.sentry.io/issues/ACME-API-1A'}/`, 'https://acme-example.sentry.io/issues/ACME', 'https://acme-example.sentry.io/issues/-1A',
    'https://acme-example.sentry.io/issues/ACME-API-', 'https://acme-example.sentry.io/issues/ACME API-1A', 'https://acme-example.de.sentry.io/issues/ACME-API-1A']) {
    assert.throws(() => run([item()], {link}), TypeError, link);
  }
  assert.throws(() => run([item()], {link: ''}), TypeError);
  assert.throws(() => run([item()], {team: 'ENG'}), TypeError);
  assert.throws(() => holderOf(item(), {link: LINK, team: 'ENG'}), TypeError);
});

test('the file is pure (no require), and pinned: ch-access-linear holds the same sha256', () => {
  const text = fs.readFileSync(FILE, 'utf8');
  assert.ok(!/\brequire\s*\(/.test(text), 'no require');
  const pinned = fs.readFileSync(path.join(__dirname, 'match.sha256'), 'utf8').trim();
  assert.ok(crypto.createHash('sha256').update(fs.readFileSync(FILE)).digest('hex') === pinned,
    "lib/match.js differs from its pin: change it and test/match.sha256 here AND ch-access-linear's copy together");
});

// Linear's list cuts a long description: 449 characters, then its own words, 500 in all
const WORDS = '… (truncated, use `get_issue` for full description)';
const cutTo = (text) => item({description: `${text.slice(0, 500 - WORDS.length)}${WORDS}`});

test('a cut text that surely shows the whole link holds it; any other cut one leaves the list unread, and needs its text', () => {
  const top = cutTo(`Sentry issue: ${LINK}\n${'x'.repeat(600)}`);
  assert.deepStrictEqual([run([top]).kind, needsText(top, {link: LINK, team: TEAM})], ['open', null]);
  for (const [name, text] of [['no link', 'x'.repeat(600)], ['a longer link cut right after this one\'s characters', `${'x'.repeat(449 - LINK.length)}${LINK}`], ['the link close to the cut', `${'x'.repeat(400 - LINK.length)} ${LINK} ${'y'.repeat(200)}`]]) {
    const i = cutTo(text);
    assert.deepStrictEqual([run([i]), run([item(), i]), needsText(i, {link: LINK, team: TEAM})], [{kind: 'unread'}, {kind: 'unread'}, 'must'], name);
    assert.deepStrictEqual(holderOf(i, {link: LINK, team: TEAM}), {holder: false, cut: true});
  }
});

test('cut is told by Linear\'s words, or by 500 characters when the words change; a text read whole is cut only when it says so', () => {
  assert.deepStrictEqual([item({description: 'x'.repeat(499)}), item({description: 'x'.repeat(500)}), item({description: 'x'.repeat(900)}), item({description: `short${WORDS}`}),
    item({description: 'x'.repeat(900), fullText: true}), item({description: `${'x'.repeat(900)}${WORDS}`, fullText: true}), item({description: null}), null].map(isCut),
  [false, true, true, true, false, true, false, false]);
  assert.strictEqual(run([item({description: `${'x'.repeat(900)} ${LINK}`, fullText: true})]).kind, 'open');
  assert.strictEqual(run([item({description: 'x'.repeat(900), fullText: true})]).kind, 'none');
});

test('a cut item of another team, or with no uuid, needs no text and decides nothing', () => {
  for (const over of [{teamId: OTHER}, {uuid: 'ENG-1'}]) {
    const i = item({description: 'x'.repeat(600), ...over});
    assert.deepStrictEqual([run([i]).kind, needsText(i, {link: LINK, team: TEAM})], ['none', null]);
  }
});

test('a cut issue made for a longer link that starts with ours is read if there is room, and unread it is none; ours shown anywhere, or any other first line, must be read', () => {
  const need = (first, rest = '') => {
    const i = cutTo(`Sentry issue: ${first}\n\n${rest}${'x'.repeat(600)}`);
    return [needsText(i, {link: LINK, team: TEAM}), run([i]).kind];
  };
  for (const first of [`${LINK}B`, `[${LINK}B](<${LINK}B>)`, `[${LINK}B](${LINK}B)`]) assert.deepStrictEqual(need(first), ['ifRoom', 'none'], first);
  for (const first of [`${LINK}B and others`, `[${LINK}B](<${LINK}C>)`, 'https://acme-example.sentry.io/issues/OTHER-9', 'https://acme-example.sentry.io/issues/6789012345/',
    'https://other-example.sentry.io/issues/ACME-API-1AB']) assert.deepStrictEqual(need(first), ['must', 'unread'], first);
  assert.deepStrictEqual(need(`${LINK}B`, `${'x'.repeat(405 - 2 * LINK.length)} ${LINK} `), ['must', 'unread']);
});
