'use strict';
// The driver's persistent home: a folder it makes and marks as its own, kept for the whole cycle so ch-access-linear's
// store ages past 24 h; a block refuses to start while the store's first time is under 24 h old.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openHome, storeAge, MARK_FILE} = require('../home');
const tmpDir = require('./tmp-dirs').tmpDirs();

const HOUR = 3600000;
const tmp = () => tmpDir('ch-p2-live-home-');
const storeFile = (home) => path.join(home, 'module_data', '@countinghouse', 'ch-access-linear', 'data', 'store.json');

test('a new folder is made and marked; the same folder opens again', () => {
  const dir = path.join(tmp(), 'home');
  assert.strictEqual(openHome(dir), dir);
  assert.ok(fs.existsSync(path.join(dir, MARK_FILE)));
  assert.strictEqual(openHome(dir), dir);
});

test('a folder that holds anything and is not marked as the driver\'s is refused', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'x'), '');
  assert.throws(() => openHome(dir), /not this driver's home/);
});

test('a countinghouse home in the user\'s home folder is refused even when empty', () => {
  assert.throws(() => openHome(path.join(os.homedir(), '.countinghouse-main')), /shared/);
  assert.throws(() => openHome(path.join(os.homedir(), '.countinghouse')), /shared/);
});

test('the store\'s age is from its first time; no store or no first time is no age', () => {
  const dir = openHome(path.join(tmp(), 'home'));
  const now = Date.parse('2026-12-26T18:00:00Z');
  assert.strictEqual(storeAge(dir, now), null);
  fs.mkdirSync(path.dirname(storeFile(dir)), {recursive: true});
  fs.writeFileSync(storeFile(dir), JSON.stringify({v: 1, first: null, intents: [], made: []}));
  assert.strictEqual(storeAge(dir, now), null);
  fs.writeFileSync(storeFile(dir), JSON.stringify({v: 1, first: now - 25 * HOUR, intents: [], made: []}));
  assert.strictEqual(storeAge(dir, now), 25 * HOUR);
  fs.writeFileSync(storeFile(dir), '{');
  assert.throws(() => storeAge(dir, now), /the store can't be read/);
});
