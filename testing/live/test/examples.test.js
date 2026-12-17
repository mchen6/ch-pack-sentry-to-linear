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
    // (E7 is sized when it starts: its count, new issues and creates come from the window then)
    if (r.raise != null && r.row !== 'E7') assert.ok((r.events != null ? r.events : r.newIssues) >= 1, `${r.row} raises nothing`);
    if (r.again) assert.strictEqual(b.rows[i - 1].runId, r.runId);
  });
});

test('the example walk block is the walk\'s own: K0 raising chosen entries and looking, K1 filing them by name after it passes, K2 the run again', () => {
  const b = read('walk.example.json');
  assert.strictEqual(b.walk, true);
  for (const r of b.rows) assert.ok(Object.hasOwn(WALK, r.row), r.row);
  const {walkBlock} = require('../walk-run');
  assert.deepStrictEqual(b.rows, walkBlock('walk-example').rows);
});

test('the examples hold no real origin and no key-like value', () => {
  const text = ['config.example.json', 'block.example.json', 'walk.example.json'].map((n) => fs.readFileSync(path.join(__dirname, '..', 'examples', n), 'utf8')).join('\n');
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text, /lin_api_|sntry|ghp_|[A-Za-z0-9]{32}/);
});

test('the example block\'s create rows come before E7, with the 11 creates E7 needs in the window before it', () => {
  const b = read('block.example.json');
  const at = b.rows.findIndex((r) => r.row === 'E7');
  assert.ok(at > 0, 'the example block holds E7');
  assert.ok(b.rows.slice(at + 1).every((r) => !(r.creates > 0)), 'a create row comes after E7');
  const before = b.expectedInWindow + b.rows.slice(0, at).reduce((n, r) => n + (r.creates || 0), 0);
  assert.ok(before >= 11, `the window holds ${before} creates when E7 starts`);
  for (const r of b.rows.slice(0, at)) if (r.creates > 0) assert.strictEqual(ROWS[r.row].files, true, r.row);
  // (E7's run reads its project's 10 most frequent issues: no earlier row raises in its project, so the read cap holds)
  assert.ok(b.rows.slice(0, at).every((r) => r.project !== b.rows[at].project), 'a row before E7 raises in its project');
});
