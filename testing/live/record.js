'use strict';
// The driver's own record: which link set each E11 run used (a set is used once), and every create's
// time, so a block starts only 24 h 10 min after the last. A JSON file the run's config names, outside the repository,
// mode 0600; one that doesn't parse is refused and left as it is.
const fs = require('node:fs');
const {linkSet} = require('./gates');

function loadRecord(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return {v: 1, sets: {}, creates: []};
    throw new Error(`the record can't be read (${e.code || e.name})`);
  }
  let r;
  try { r = JSON.parse(text); } catch { throw new Error('the record can\'t be read (not JSON)'); }
  if (r == null || r.v !== 1 || typeof r.sets !== 'object' || !Array.isArray(r.creates)) throw new Error('the record can\'t be read (not this driver\'s)');
  return r;
}

function saveRecord(file, r) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(r, null, 2), {mode: 0o600});
  fs.renameSync(tmp, file);
}

function useSet(r, set, run, at) {
  const why = linkSet({record: r, set});
  if (why != null) throw new Error(why);
  r.sets[set] = {run, at};
}

function noteCreates(r, run, times) {
  for (const at of times) r.creates.push({run, at});
}

function lastCreateAt(r) {
  const times = r.creates.map((c) => Date.parse(c.at)).filter(Number.isFinite);
  return times.length === 0 ? null : Math.max(...times);
}

module.exports = {loadRecord, saveRecord, useSet, noteCreates, lastCreateAt};
