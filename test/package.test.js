'use strict';
// What the package ships and what it is built with: the module's own files only (never its tests or the stand-in
// copy), and dependencies that resolve the same on every machine (never a path to a local checkout).
const test = require('node:test');
const assert = require('node:assert');
const pkg = require('../package.json');
const lock = require('../package-lock.json');

test('the package ships the module\'s files only: api.json, schema.json, handlers and lib', () => {
  assert.deepStrictEqual(pkg.files, ['api.json', 'schema.json', 'handlers/', 'lib/']);
});

test('the runtime it validates against is a pinned commit, and no dependency is a local path', () => {
  assert.match(pkg.devDependencies.countinghouse, /^github:mchen6\/countinghouse#[0-9a-f]{40}$/);
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, spec] of Object.entries(pkg[field] || {})) assert.ok(!/^(file|link):/.test(spec), `package.json ${field}.${name} is a local path`);
  }
  for (const [where, entry] of Object.entries(lock.packages)) {
    assert.ok(entry.link !== true, `package-lock.json ${where} is a link`);
    assert.ok(!/^(file|link):/.test(String(entry.resolved || '')), `package-lock.json ${where} resolves to a local path`);
  }
});
