'use strict';
// The driver's persistent home (the runtime's store, modules and module data): one folder the driver makes and marks
// as its own, kept for the whole cycle, so ch-access-linear's store ages past the 24 h before which every comment is
// a draft. Never a shared countinghouse home. A clean-up never resets it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MARK_FILE = '.ch-pack-sentry-to-linear-live-home';
const SHARED = /^\.countinghouse/;

function openHome(dir) {
  const abs = path.resolve(dir);
  if (path.dirname(abs) === os.homedir() && SHARED.test(path.basename(abs))) throw new Error('a shared countinghouse home is never the driver\'s home');
  const mark = path.join(abs, MARK_FILE);
  if (fs.existsSync(mark)) return abs;
  if (fs.existsSync(abs) && fs.readdirSync(abs).length > 0) throw new Error('the folder holds files and is not this driver\'s home');
  fs.mkdirSync(abs, {recursive: true, mode: 0o700});
  fs.writeFileSync(mark, JSON.stringify({made: new Date().toISOString(), by: 'ch-pack-sentry-to-linear live driver'}), {mode: 0o600});
  return abs;
}

const storeFile = (home) => path.join(home, 'module_data', '@countinghouse', 'ch-access-linear', 'data', 'store.json');

// ms since the store's first time, or null when there is no store or it has no first time yet
function storeAge(home, now) {
  let text;
  try { text = fs.readFileSync(storeFile(home), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error(`the store can't be read (${e.code || e.name})`);
  }
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('the store can\'t be read (not JSON)'); }
  if (doc == null || doc.first == null) return null;
  if (!Number.isSafeInteger(doc.first)) throw new Error('the store can\'t be read (its first time)');
  return now - doc.first;
}

module.exports = {openHome, storeAge, MARK_FILE};
