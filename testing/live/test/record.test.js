'use strict';
// The driver's own record (which link set each run used, each create's time) and its output guard (no output holds a
// key's text).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {loadRecord, saveRecord, useSet, noteCreates, lastCreateAt} = require('../record');
const {makeGuard} = require('../guard');
const tmpDir = require('./tmp-dirs').tmpDirs();

const tokenOf = (name) => ['fake', name, 'token', 'Q'.repeat(24)].join('-');
const tmp = () => tmpDir('ch-p2-live-');

test('a link set is recorded with the run that used it, and refused after', () => {
  const r = loadRecord(path.join(tmp(), 'none.json'));
  useSet(r, 1, 'r1', '2026-12-26T18:00:00.000Z');
  assert.deepStrictEqual(r.sets[1], {run: 'r1', at: '2026-12-26T18:00:00.000Z'});
  assert.throws(() => useSet(r, 1, 'r2', '2026-12-29T18:00:00.000Z'), /set 1 .* r1/);
});

test('the last create is the latest time any run noted', () => {
  const r = loadRecord(path.join(tmp(), 'none.json'));
  assert.strictEqual(lastCreateAt(r), null);
  noteCreates(r, 'r1', ['2026-12-26T18:00:00.000Z', '2026-12-26T18:05:00.000Z']);
  noteCreates(r, 'r2', ['2026-12-26T17:00:00.000Z']);
  assert.strictEqual(lastCreateAt(r), Date.parse('2026-12-26T18:05:00.000Z'));
});

test('the record is saved whole and read back as it was', () => {
  const f = path.join(tmp(), 'record.json');
  const r = loadRecord(f);
  useSet(r, 2, 'r1', '2026-12-26T18:00:00.000Z');
  saveRecord(f, r);
  assert.deepStrictEqual(loadRecord(f), r);
  // (Windows keeps no owner, group and other bits: node answers 0o666 for any file that can be written)
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
});

test('a record that does not parse is refused, never replaced', () => {
  const f = path.join(tmp(), 'record.json');
  fs.writeFileSync(f, '{');
  assert.throws(() => loadRecord(f), /the record can't be read/);
});

test('the guard refuses text holding a key file\'s text, or a DSN\'s key part', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'k'), `${tokenOf('linear')}\n`);
  fs.writeFileSync(path.join(dir, 'dsn'), 'https://0123456789abcdef0123456789abcdef@o0.ingest.example.invalid/1\n');
  const g = makeGuard([path.join(dir, 'k'), path.join(dir, 'dsn')]);
  assert.strictEqual(g.check('{"issues": 3}'), '{"issues": 3}');
  assert.throws(() => g.check(`x ${tokenOf('linear')} y`), /would hold a key/);
  assert.throws(() => g.check('0123456789abcdef0123456789abcdef'), /would hold a key/);
});

test('values found at run time are refused too, from four characters', () => {
  const g = makeGuard([]);
  g.also(['org-x', 'web', null]);
  assert.throws(() => g.check('a org-x b'), /refused: the output would hold a key/);
  assert.strictEqual(g.check('the web of things'), 'the web of things');
});
