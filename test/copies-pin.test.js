'use strict';
// lib/parts.js (the part-call adapters batch.js takes), testing/stand-in.js (the stand-in every pack 2 test runs
// on) and testing/linear-answers.js (Linear's answers in the shapes the probes recorded) are ch-access-linear's,
// copied byte for byte and pinned by their sha256: the scenario's chain calls its parts the way the last hop does,
// and both packages test on the same stand-in and the same answers. A change moves each copy and its pin file here
// together.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
for (const [file, pin] of [['lib/parts.js', 'parts.sha256'], ['testing/stand-in.js', 'stand-in.sha256'],
  ['testing/linear-answers.js', 'linear-answers.sha256'], ['lib/linear-link.js', 'linear-link.sha256']]) {
  test(`${file} is the pinned copy`, () => {
    assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} is missing`);
    const pinned = fs.readFileSync(path.join(__dirname, pin), 'utf8').trim();
    assert.ok(crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex') === pinned,
      `${file} differs from its pin: change it and test/${pin} here AND ch-access-linear's copy together`);
  });
}
