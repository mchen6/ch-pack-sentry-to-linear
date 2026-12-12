'use strict';
// The driver's output guard (it refuses to write any output holding a key's text): every key
// file the run uses is read once, kept in memory, and check(text) refuses text that holds one. For a DSN file, its
// key part (the URL's user) is checked too.
const fs = require('node:fs');

const MIN = 8;

function secretsOf(file) {
  const text = fs.readFileSync(file, 'utf8').trim();
  const out = [text];
  try {
    const u = new URL(text);
    if (u.username !== '') out.push(decodeURIComponent(u.username));
    if (u.password !== '') out.push(decodeURIComponent(u.password));
  } catch { /* not a URL: the text alone */ }
  return out.filter((s) => s.length >= MIN);
}

// also(values): values found at run time (the Sentry org and projects), refused from ALSO_MIN characters
const ALSO_MIN = 4;

function makeGuard(files) {
  const secrets = files.flatMap(secretsOf);
  return {
    also(values) {
      for (const v of values) if (typeof v === 'string' && v.length >= ALSO_MIN) secrets.push(v);
    },
    check(text) {
      const s = String(text);
      if (secrets.some((k) => s.includes(k))) throw new Error('refused: the output would hold a key; nothing was written');
      return s;
    },
  };
}

module.exports = {makeGuard};
