'use strict';
// The fixture app's checkout, held to the commit a run names, on a fake git.
const test = require('node:test');
const assert = require('node:assert');
const {fixtureAt} = require('../fixture-at');

const HEAD = 'f'.repeat(40);
function fakeGit({head = HEAD, headStatus = 0, changes = '', changesStatus = 0} = {}) {
  const runs = [];
  return {runs, run: (cmd, args) => {
    runs.push([cmd, ...args]);
    return args[2] === 'rev-parse' ? {status: headStatus, stdout: `${head}\n`} : {status: changesStatus, stdout: changes};
  }};
}

test('a fixture at the expected commit, with nothing changed, is accepted', () => {
  const g = fakeGit();
  assert.deepStrictEqual(fixtureAt({dir: '/fx', commit: HEAD}, g.run), {commit: HEAD});
  assert.deepStrictEqual(g.runs, [['git', '-C', '/fx', 'rev-parse', 'HEAD'], ['git', '-C', '/fx', 'status', '--porcelain']]);
});

test('a fixture at another commit, or with changes not committed, is refused', () => {
  const other = 'e'.repeat(40);
  assert.deepStrictEqual(fixtureAt({dir: '/fx', commit: HEAD}, fakeGit({head: other}).run), {why: `the fixture is at ${other}, not at the expected ${HEAD}`});
  for (const changes of [' M lib/sets.js\n', '?? lib/new.js\n']) {
    assert.deepStrictEqual(fixtureAt({dir: '/fx', commit: HEAD}, fakeGit({changes}).run), {why: 'the fixture has changes not committed'});
  }
});

test('an expected commit that is missing or not a full id is refused, and git is not asked', () => {
  for (const commit of [undefined, null, '', 'main', HEAD.slice(0, 7), HEAD.toUpperCase(), `${HEAD}\n`]) {
    const g = fakeGit();
    assert.deepStrictEqual(fixtureAt({dir: '/fx', commit}, g.run), {why: 'the expected fixture commit is missing or not a full commit id'}, JSON.stringify(commit));
    assert.deepStrictEqual(g.runs, []);
  }
});

test('a git command that fails is a refusal', () => {
  assert.deepStrictEqual(fixtureAt({dir: '/fx', commit: HEAD}, fakeGit({headStatus: 128}).run), {why: 'git rev-parse in the fixture exited 128'});
  assert.deepStrictEqual(fixtureAt({dir: '/fx', commit: HEAD}, fakeGit({changesStatus: 128}).run), {why: 'git status in the fixture exited 128'});
});
