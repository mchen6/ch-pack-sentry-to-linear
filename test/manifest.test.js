'use strict';
// The scenario's package.json: a scenario, whose countinghouse.calls are exactly the part addresses lib calls (its
// ADDRESS tables and the cleaning parts), each once. The runtime binds a scenario's calls from this list: an address
// lib calls that isn't declared would be refused, and one declared that lib doesn't call allows a hop lib never makes.
const test = require('node:test');
const assert = require('node:assert');
const pkg = require('../package.json');

test('the package is a scenario and declares exactly the parts lib calls, each once', () => {
  const ch = pkg.countinghouse;
  assert.ok(ch != null && typeof ch === 'object', 'package.json has no countinghouse field');
  assert.strictEqual(ch.role, 'scenario');
  assert.ok(Array.isArray(ch.calls), 'countinghouse.calls is not a list');
  const used = [require('../lib/read').ADDRESS, require('../lib/write').ADDRESS, require('../lib/parts').PARTS].flatMap(Object.values);
  assert.strictEqual(new Set(ch.calls).size, ch.calls.length, 'countinghouse.calls names an address twice');
  assert.deepStrictEqual([...ch.calls].sort(), [...new Set(used)].sort());
});
