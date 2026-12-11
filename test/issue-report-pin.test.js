'use strict';
// The issue-report part the stand-in loads (node_modules/@countinghouse/ch-step-issue-report) is the one these rows
// were written against: its assemble, its plain(), its entry schema, and its api.json and schema.json, each pinned by
// its sha256 (test/issue-report.sha256). An older or moved checkout fails here instead of passing on other bytes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PART = path.join(__dirname, '..', 'node_modules', '@countinghouse', 'ch-step-issue-report');
const PINS = fs.readFileSync(path.join(__dirname, 'issue-report.sha256'), 'utf8').trim().split('\n').map((l) => l.split(/\s+/));

test('the issue-report part loaded is the pinned one: its assemble, plain(), entry schema, api.json and schema.json', () => {
  assert.deepStrictEqual(PINS.map((p) => p[1]).sort(), ['api.json', 'entry.schema.json', 'lib/issue-report.js', 'lib/plain.js', 'schema.json']);
  for (const [sha, file] of PINS) {
    const at = path.join(PART, file);
    assert.ok(fs.existsSync(at), `${file} is missing from the issue-report part`);
    assert.ok(crypto.createHash('sha256').update(fs.readFileSync(at)).digest('hex') === sha,
      `${file} of the issue-report part differs from its pin: update the part, or move the pin with the part`);
  }
});

// The scenario takes a frame's scheme off before the chain (lib/read.js sourcePath); issue-report's assemble takes the
// same schemes off with its own rule, which it doesn't export. Each row says which step gives the file assemble
// answers: its scheme rule alone, or that rule leaving the scheme and its plain() removing the link.
const {assemble} = require('@countinghouse/ch-step-issue-report/lib/issue-report');
const {sourcePath} = require('../lib/read');

const SCHEMES = [
  // [the file Sentry gives, the file once the scheme rule has run, the file assemble answers (null: no frame), the step
  // that decides it]
  ['app:///lib/db.js', 'lib/db.js', 'lib/db.js', 'scheme rule'],
  ['APP:///Main.js', 'Main.js', 'Main.js', 'scheme rule'],
  ['webpack:///./src/App.js', './src/App.js', './src/App.js', 'scheme rule'],
  ['webpack-internal:///./src/b.js', './src/b.js', './src/b.js', 'scheme rule'],
  ['Webpack-Internal:///./src/c.js', './src/c.js', './src/c.js', 'scheme rule'],
  ['native://x.js', 'x.js', 'x.js', 'scheme rule'],
  ['native:///y.js', 'y.js', 'y.js', 'scheme rule'],
  ['app://host/z.js', 'host/z.js', 'host/z.js', 'scheme rule'],
  ['file:///srv/a.js', '/srv/a.js', '/srv/a.js', 'scheme rule'],
  ['FILE:///srv/d.js', '/srv/d.js', '/srv/d.js', 'scheme rule'],
  // a scheme alone leaves an empty file, and assemble keeps no frame for it
  ['app:///', '', null, 'scheme rule'],
  ['src/app.js', 'src/app.js', 'src/app.js', 'scheme rule'],
  ['https://cdn.example.invalid/x.js', 'https://cdn.example.invalid/x.js', '[link removed]', 'plain()']
];
const assembledFile = (file) => {
  const r = assemble({org: 'acme-example', window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'}, coverage: {deadlineHit: false},
    issues: [{shortId: 'ACME-API-1', level: 'error', count: 1, users: 1, firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z',
      title: 't', culprit: null, linear: {match: null, possibleMatch: null}, frames: [{file, function: 'f', line: 1}]}]});
  assert.ok(r.output != null && r.output.issues.length === 1, `assemble took the issue with the frame ${file}`);
  const frames = r.output.issues[0].frames;
  return frames.length === 0 ? null : frames[0].file;
};

test('the scenario takes off the same frame schemes as the installed issue-report, and leaves the same ones', () => {
  for (const [file, stripped] of SCHEMES) assert.strictEqual(sourcePath(file), stripped, `the scenario's scheme rule on ${file}`);
});

test('the installed issue-report answers each frame file as its scheme rule, or for a scheme it leaves its plain(), decides', () => {
  for (const [file, , answered, by] of SCHEMES) assert.strictEqual(assembledFile(file), answered, `issue-report's ${by} on ${file}`);
  for (const [file, stripped, answered, by] of SCHEMES) {
    if (by === 'scheme rule') assert.strictEqual(assembledFile(stripped), answered, `issue-report's scheme rule leaves ${stripped} as it is`);
  }
});
