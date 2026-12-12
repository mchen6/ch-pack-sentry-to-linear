'use strict';
// The example config and block hold every field the driver reads, and only fictional values.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {ROWS} = require('../rows');
const {WALK} = require('../walk');

const read = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples', n), 'utf8'));

test('the example config names every field the live deps read', () => {
  const c = read('config.example.json');
  for (const k of ['home', 'record', 'sendLog', 'committedLog', 'session', 'timeZone', 'fixtureDir', 'fixtureCommit', 'markerPrefix', 'settings']) assert.ok(Object.hasOwn(c, k), k);
  assert.deepStrictEqual(Object.keys(c.sentry).sort(), ['dsns', 'keyFile']);
  assert.deepStrictEqual(Object.keys(c.sentry.dsns).sort(), ['a', 'b', 'c']);
  for (const k of ['team', 'otherTeam', 'readKeyFile', 'teamKeyFile', 'otherTeamFixture']) assert.ok(Object.hasOwn(c.linear, k), `linear.${k}`);
});

test('the example block\'s rows are rows the driver checks, each raise naming its events, an again row after the row it repeats', () => {
  const b = read('block.example.json');
  b.rows.forEach((r, i) => {
    assert.ok(Object.hasOwn(ROWS, r.row), r.row);
    if (r.raise != null) assert.ok((r.events != null ? r.events : r.newIssues) >= 1, `${r.row} raises nothing`);
    if (r.again) assert.strictEqual(b.rows[i - 1].runId, r.runId);
  });
});

test('the example walk block is K1 raising chosen entries, then K2 repeating its run, in a walk block', () => {
  const b = read('walk.example.json');
  assert.strictEqual(b.walk, true);
  assert.deepStrictEqual(b.rows.map((r) => r.row), ['K1', 'K2']);
  for (const r of b.rows) assert.ok(Object.hasOwn(WALK, r.row), r.row);
  const [k1, k2] = b.rows;
  assert.ok(Array.isArray(k1.raise.only) && k1.raise.only.length === k1.newIssues && k1.newIssues === k1.creates);
  assert.strictEqual(k1.comments, 0);
  assert.deepStrictEqual([k2.again, k2.runId, k2.project, k2.creates, k2.comments], [true, k1.runId, k1.project, 0, 0]);
});

test('the examples hold no real origin and no key-like value', () => {
  const text = ['config.example.json', 'block.example.json', 'walk.example.json'].map((n) => fs.readFileSync(path.join(__dirname, '..', 'examples', n), 'utf8')).join('\n');
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text, /lin_api_|sntry|ghp_|[A-Za-z0-9]{32}/);
});
