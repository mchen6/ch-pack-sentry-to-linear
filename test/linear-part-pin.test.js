'use strict';
// The ch-access-linear part the rows load (node_modules/@countinghouse/ch-access-linear) is the one they were written
// against: every file of its handlers, lib and testing, and its api.json and schema.json, each pinned by its sha256
// (test/linear-part.sha256). A part with a file changed, added or removed fails here instead of passing on other bytes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PART = path.join(__dirname, '..', 'node_modules', '@countinghouse', 'ch-access-linear');
const PINS = fs.readFileSync(path.join(__dirname, 'linear-part.sha256'), 'utf8').trim().split('\n').map((l) => l.split(/\s+/));
const filesIn = (dir) => !fs.existsSync(path.join(PART, dir)) ? [] : fs.readdirSync(path.join(PART, dir), {withFileTypes: true})
  .flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name)) : [path.join(dir, e.name).split(path.sep).join('/')]));

test('the ch-access-linear part loaded is the pinned one: every file of its handlers, lib and testing, and its api.json and schema.json', () => {
  assert.deepStrictEqual([...filesIn('handlers'), ...filesIn('lib'), ...filesIn('testing'), 'api.json', 'schema.json'].sort(), PINS.map((p) => p[1]).sort());
  for (const [sha, file] of PINS) {
    assert.ok(fs.existsSync(path.join(PART, file)), `${file} is missing from the ch-access-linear part`);
    assert.ok(crypto.createHash('sha256').update(fs.readFileSync(path.join(PART, file))).digest('hex') === sha,
      `${file} of the ch-access-linear part differs from its pin: update the part, or move the pin with the part`);
  }
});
