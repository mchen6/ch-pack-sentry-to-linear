'use strict';
// The ch-access-sentry part the stand-in loads (node_modules/@countinghouse/ch-access-sentry) is the one these rows
// were written against: its recentIssues handler and the files it loads, and its api.json and schema.json, each pinned
// by its sha256 (test/sentry-part.sha256). An older or moved checkout fails here instead of passing on other bytes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PART = path.join(__dirname, '..', 'node_modules', '@countinghouse', 'ch-access-sentry');
const PINS = fs.readFileSync(path.join(__dirname, 'sentry-part.sha256'), 'utf8').trim().split('\n').map((l) => l.split(/\s+/));

test('the ch-access-sentry part loaded is the pinned one: its recentIssues handler and the files it loads, and its api.json and schema.json', () => {
  assert.deepStrictEqual(PINS.map((p) => p[1]).sort(), ['api.json', 'handlers/sentryService/recentIssues.js', 'lib/clock.js', 'lib/issues.js', 'lib/org.js', 'lib/remote.js', 'schema.json']);
  for (const [sha, file] of PINS) {
    const at = path.join(PART, file);
    assert.ok(fs.existsSync(at), `${file} is missing from the ch-access-sentry part`);
    assert.ok(crypto.createHash('sha256').update(fs.readFileSync(at)).digest('hex') === sha,
      `${file} of the ch-access-sentry part differs from its pin: update the part, or move the pin with the part`);
  }
});
