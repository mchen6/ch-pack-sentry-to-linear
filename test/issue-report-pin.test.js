'use strict';
// The issue-report part the stand-in loads (node_modules/@countinghouse/ch-step-issue-report) is the one these rows
// were written against: its assemble, its plain() and its entry schema, each pinned by its sha256
// (test/issue-report.sha256). An older or moved checkout fails here instead of passing on other bytes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PART = path.join(__dirname, '..', 'node_modules', '@countinghouse', 'ch-step-issue-report');
const PINS = fs.readFileSync(path.join(__dirname, 'issue-report.sha256'), 'utf8').trim().split('\n').map((l) => l.split(/\s+/));

test('the issue-report part loaded is the pinned one: its assemble, plain() and entry schema', () => {
  assert.deepStrictEqual(PINS.map((p) => p[1]).sort(), ['entry.schema.json', 'lib/issue-report.js', 'lib/plain.js']);
  for (const [sha, file] of PINS) {
    const at = path.join(PART, file);
    assert.ok(fs.existsSync(at), `${file} is missing from the issue-report part`);
    assert.ok(crypto.createHash('sha256').update(fs.readFileSync(at)).digest('hex') === sha,
      `${file} of the issue-report part differs from its pin: update the part, or move the pin with the part`);
  }
});
