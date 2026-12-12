'use strict';
// The fixture app's checkout, held to the one commit a run expects: the sets a run raises, and the files the walk's
// bundle takes, are that commit's. Files git ignores don't count as changes.
//   fixtureAt({dir, commit}) -> {commit} | {why}
const {spawnSync} = require('node:child_process');

const FULL_ID = /^[0-9a-f]{40}$/;

function fixtureAt({dir, commit}, run = spawnSync) {
  if (typeof commit !== 'string' || !FULL_ID.test(commit)) return {why: 'the expected fixture commit is missing or not a full commit id'};
  const git = (...args) => run('git', ['-C', dir, ...args], {encoding: 'utf8'});
  const head = git('rev-parse', 'HEAD');
  if (head.status !== 0) return {why: `git rev-parse in the fixture exited ${head.status}`};
  const at = head.stdout.trim();
  if (at !== commit) return {why: `the fixture is at ${at}, not at the expected ${commit}`};
  const changes = git('status', '--porcelain');
  if (changes.status !== 0) return {why: `git status in the fixture exited ${changes.status}`};
  if (changes.stdout.trim() !== '') return {why: 'the fixture has changes not committed'};
  return {commit};
}

module.exports = {fixtureAt};
