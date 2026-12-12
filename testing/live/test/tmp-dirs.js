'use strict';
// Each test file's temporary folders, removed when the file's tests end: call tmpDirs() at the file's top level.
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function tmpDirs() {
  const made = [];
  test.after(() => { for (const d of made) fs.rmSync(d, {recursive: true, force: true, maxRetries: 3}); });
  return (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; };
}

module.exports = {tmpDirs};
