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

// lib/issue-report.js is the installed part's own file, copied byte for byte: the scenario takes a frame's scheme off
// (sourcePath), and picks the files and the year up to firstSeen it reads on GitHub (commitFiles, yearBefore), by the
// rules assemble uses.
test('lib/issue-report.js is the issue-report part\'s own file, byte for byte', () => {
  const ours = fs.readFileSync(path.join(__dirname, '..', 'lib', 'issue-report.js'));
  assert.ok(ours.equals(fs.readFileSync(path.join(PART, 'lib', 'issue-report.js'))),
    'lib/issue-report.js differs from the issue-report part\'s: copy it again with the part');
});

// An issue carries its Sentry project to the GitHub step; assemble takes the issue with it, and the entry has none.
test('an issue with its project passes assemble, and its entry has no project', () => {
  const {assemble} = require('@countinghouse/ch-step-issue-report/lib/issue-report');
  const r = assemble({org: 'acme-example', window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'}, coverage: {deadlineHit: false},
    issues: [{shortId: 'ACME-API-1', project: 'acme-api', level: 'error', count: 1, users: 1, firstSeen: '2026-11-30T10:00:00Z',
      lastSeen: '2026-12-01T10:00:00Z', title: 't', culprit: null, linear: {match: null, possibleMatch: null}, frames: [],
      github: {state: 'noRepo', why: 'unset'}, ci: {state: 'noRepo'}}]});
  assert.ok(r.output != null && r.output.issues.length === 1, 'assemble took the issue');
  assert.ok(!Object.prototype.hasOwnProperty.call(r.output.issues[0], 'project'), 'the entry has no project');
});
