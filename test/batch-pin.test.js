'use strict';
// lib/batch.js and lib/sentry-link.js (which batch.js requires) are ch-access-linear's, copied byte for byte and
// pinned as one pair: the chain this scenario runs is the one the Linear write tools check against. A change moves
// both copies and test/batch.sha256 here together.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const PINS = fs.readFileSync(path.join(__dirname, 'batch.sha256'), 'utf8').trim().split('\n').map((l) => l.split(/\s+/));

test('batch.js and sentry-link.js are the pinned pair: ch-access-linear holds the same sha256s', () => {
  assert.strictEqual(PINS.length, 2);
  assert.deepStrictEqual(PINS.map((p) => p[1]).sort(), ['lib/batch.js', 'lib/sentry-link.js']);
  for (const [sha, file] of PINS) {
    const at = path.join(ROOT, file);
    assert.ok(fs.existsSync(at), `${file} is missing`);
    assert.ok(crypto.createHash('sha256').update(fs.readFileSync(at)).digest('hex') === sha,
      `${file} differs from its pin: change it and test/batch.sha256 here AND ch-access-linear's copy together`);
  }
});

test('batch.js requires only its pinned partner', () => {
  const text = fs.readFileSync(path.join(ROOT, 'lib/batch.js'), 'utf8');
  assert.deepStrictEqual([...text.matchAll(/require\(([^)]*)\)/g)].map((m) => m[1]), ["'./sentry-link'"]);
  assert.ok(!/require\(/.test(fs.readFileSync(path.join(ROOT, 'lib/sentry-link.js'), 'utf8')), 'sentry-link.js requires nothing');
});

test('the copies are the installed ch-access-linear\'s, byte for byte', () => {
  const part = path.join(ROOT, 'node_modules', '@countinghouse', 'ch-access-linear');
  for (const file of ['lib/batch.js', 'lib/sentry-link.js']) {
    assert.ok(fs.readFileSync(path.join(ROOT, file)).equals(fs.readFileSync(path.join(part, file))),
      `${file} differs from the installed ch-access-linear's: copy it, and move its pin with it`);
  }
});
