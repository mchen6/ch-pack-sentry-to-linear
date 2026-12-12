'use strict';
// The stand-in lets a part's handlers call only the parts its package.json declares in countinghouse.calls, and reach
// only the remotes it declares in countinghouse.remotes, read from the fixtures' part directory. The ch-access-linear
// and ch-access-sentry fixtures' package.json files carry the installed parts' own role, calls and remotes, so a part
// that declares other calls or remotes fails here instead of passing on the old ones.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

for (const part of ['ch-access-linear', 'ch-access-sentry']) {
  test(`the ${part} fixture declares the installed part's role, calls and remotes`, () => {
    const installed = require(`@countinghouse/${part}/package.json`).countinghouse;
    const file = path.join(__dirname, 'fixtures', 'parts', part, 'package.json');
    assert.ok(fs.existsSync(file), `the ${part} fixture has no package.json`);
    const declared = {role: installed.role};
    if (installed.calls !== undefined) declared.calls = installed.calls;
    declared.remotes = installed.remotes;
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {name: `@countinghouse/${part}`, private: true, countinghouse: declared});
  });
}
