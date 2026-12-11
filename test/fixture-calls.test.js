'use strict';
// The stand-in lets a part's handlers call only the parts its package.json declares, read from the fixtures' part
// directory. The ch-access-linear fixture's package.json carries the installed part's own role and calls, so a part
// that declares other calls fails here instead of passing on the old ones.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const installed = require('@countinghouse/ch-access-linear/package.json').countinghouse;
const FIXTURE = path.join(__dirname, 'fixtures', 'parts', 'ch-access-linear', 'package.json');

test('the ch-access-linear fixture declares the installed part\'s role and calls', () => {
  assert.ok(fs.existsSync(FIXTURE), 'the ch-access-linear fixture has no package.json');
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  assert.deepStrictEqual(fixture, {name: '@countinghouse/ch-access-linear', private: true,
    countinghouse: {role: installed.role, calls: installed.calls}});
});
