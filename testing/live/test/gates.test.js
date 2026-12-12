'use strict';
// The driver's refusals before a block or a run: each returns null when the run may go on, or the reason
// it may not.
const test = require('node:test');
const assert = require('node:assert');
const G = require('../gates');

const MIN = 60000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-26T18:00:00Z');

test('a block starts only 24 h 10 min after the previous block\'s last create', () => {
  assert.strictEqual(G.blockStart({lastCreateAt: null, now: T0}), null);
  assert.strictEqual(G.blockStart({lastCreateAt: T0, now: T0 + 24 * HOUR + 10 * MIN}), null);
  assert.match(G.blockStart({lastCreateAt: T0, now: T0 + 24 * HOUR + 10 * MIN - 1}), /24 h 10 min/);
});

test('a block whose creates do not fit the team\'s 20 in the window is refused', () => {
  assert.strictEqual(G.creates({inWindow: 4, planned: 16}), null);
  assert.match(G.creates({inWindow: 5, planned: 16}), /21 .* 20/);
});

test('a block is refused when the window does not hold what the plan expects', () => {
  assert.strictEqual(G.expected({inWindow: 3, expected: 3}), null);
  assert.match(G.expected({inWindow: 4, expected: 3}), /holds 4 .* expects 3/);
});

test('a run whose scope lists more than 10 unresolved issues is refused', () => {
  assert.strictEqual(G.readCap({unresolved: 10}), null);
  assert.match(G.readCap({unresolved: 11}), /11 unresolved .* 10/);
});

test('the driver refuses to start when the test workspace holds more than 200 issues', () => {
  assert.strictEqual(G.workspace({issues: 200}), null);
  assert.match(G.workspace({issues: 201}), /201 issues.* 200/);
});

test('E11 is refused while an issue of the other team was updated in the last 10 minutes', () => {
  const at = (ms) => new Date(ms).toISOString();
  assert.strictEqual(G.otherTeamQuiet({updatedAt: [at(T0 - 10 * MIN - 1), at(T0 - HOUR)], now: T0}), null);
  assert.match(G.otherTeamQuiet({updatedAt: [at(T0 - HOUR), at(T0 - 10 * MIN)], now: T0}), /10 minutes/);
});

test('an updatedAt that is not a time counts as recent', () => {
  assert.match(G.otherTeamQuiet({updatedAt: ['not a time'], now: T0}), /10 minutes/);
});

test('a link set is used once: a set already in the record is refused', () => {
  const record = {sets: {1: {run: 'r1'}}};
  assert.strictEqual(G.linkSet({record, set: 2}), null);
  assert.match(G.linkSet({record, set: 1}), /set 1 .* r1/);
  assert.match(G.linkSet({record, set: 5}), /set 5/);
});

test('a block refuses to start while the home\'s store is under 24 h old or has no first time', () => {
  assert.strictEqual(G.storeOld({age: 24 * HOUR}), null);
  assert.match(G.storeOld({age: 24 * HOUR - 1}), /under 24 h/);
  assert.match(G.storeOld({age: null}), /no first time/);
});
