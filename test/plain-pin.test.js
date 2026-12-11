'use strict';
// lib/plain.js is ch-step-issue-report's common plain(), copied byte for byte and pinned by its sha256: the chain this
// scenario runs and the Linear write tools' check use the same file. A change moves every copy and test/plain.sha256
// here together.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE = path.join(__dirname, '..', 'lib', 'plain.js');

test('plain.js is the pinned file, and requires nothing', () => {
  assert.ok(fs.existsSync(FILE), 'lib/plain.js is missing');
  const pinned = fs.readFileSync(path.join(__dirname, 'plain.sha256'), 'utf8').trim();
  assert.ok(crypto.createHash('sha256').update(fs.readFileSync(FILE)).digest('hex') === pinned,
    "lib/plain.js differs from its pin: change it and test/plain.sha256 here AND every other copy together");
  assert.ok(!/\brequire\s*\(/.test(fs.readFileSync(FILE, 'utf8')), 'no require');
});
