'use strict';
// The scenario's package.json: a scenario, whose countinghouse.calls are exactly the part addresses lib calls (its
// ADDRESS tables and the cleaning parts), each once. The runtime binds a scenario's calls from this list: an address
// lib calls that isn't declared would be refused, and one declared that lib doesn't call allows a hop lib never makes.
const test = require('node:test');
const assert = require('node:assert');
const pkg = require('../package.json');
const {LIST_RUNS, FAILED_JOBS, RUN_COMMITS} = require('../lib/ci');
// the GitHub part's addresses lib calls: the commits of each frame file, and CI on the release's commit
const GITHUB = {fileCommits: require('../lib/github').FILE_COMMITS, listRuns: LIST_RUNS, failedJobs: FAILED_JOBS, runCommits: RUN_COMMITS};

test('the package is a scenario and declares exactly the parts lib calls, each once', () => {
  const ch = pkg.countinghouse;
  assert.ok(ch != null && typeof ch === 'object', 'package.json has no countinghouse field');
  assert.strictEqual(ch.role, 'scenario');
  assert.ok(Array.isArray(ch.calls), 'countinghouse.calls is not a list');
  const used = [require('../lib/read').ADDRESS, require('../lib/write').ADDRESS, require('../lib/parts').PARTS, GITHUB].flatMap(Object.values);
  assert.strictEqual(new Set(ch.calls).size, ch.calls.length, 'countinghouse.calls names an address twice');
  assert.deepStrictEqual([...ch.calls].sort(), [...new Set(used)].sort());
});

// GitHub is the one optional part: without its credential the scenario still loads and runs, and the start line says
// what is left out.
test('the GitHub part is optional, and what is left out without it is said', () => {
  const ch = pkg.countinghouse;
  assert.deepStrictEqual(ch.optionalCalls, Object.values(GITHUB));
  assert.deepStrictEqual(ch.optionalWithout, {'ch-access-github': 'no commit or CI is checked on GitHub'});
});
