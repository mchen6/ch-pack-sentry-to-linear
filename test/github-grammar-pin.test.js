'use strict';
// The repository and login grammars of lib/repo-setting.js are ch-access-github's own: on one case list, repoOf and
// loginOk agree with the installed part's parseRepo and authorLoginOf (node_modules/@countinghouse/ch-access-github).
// A part whose grammar moved fails here, before a repository or login one side takes is refused by the other.
const test = require('node:test');
const assert = require('node:assert');
const {repoOf, loginOk} = require('../lib/repo-setting');
const github = require('@countinghouse/ch-access-github/lib/input');

const o39 = 'o'.repeat(39);
const REPOS = ['acme-example/api', 'a-/r', `${o39}/r`, `${o39}o/r`, `o/${'n'.repeat(100)}`, `o/${'n'.repeat(101)}`, 'o/.', 'o/..', 'o/...',
  'o/.a', 'o/a.', 'o/r/x', 'o /r', 'o/r ', 'O_x/r', '-o/r', 'o/r_x-y.z', 'o', '/r', 'o/', '', null, 7];
const x39 = 'x'.repeat(39);
const LOGINS = ['jdoe', 'jdoe_acme', 'a-', 'a--b', '-a', '@x', 'a b', x39, `${x39}x`, `${x39}[bot]`, `${x39}x[bot]`, 'dependabot[bot]',
  'jdoe_ac', 'jdoe_abcdefghi', 'jdoe_acme[bot]', 'a_b_cde', '[bot]', '', `${'x'.repeat(35)}_abc`, `${'x'.repeat(35)}_abcd`,
  'x[bot][bot]', '\u00e9', 'jdoe@example.invalid', null, 5];

test('a repository is read the same as ch-access-github\'s parseRepo reads it', () => {
  for (const v of REPOS) {
    const theirs = github.parseRepo(v);
    assert.deepStrictEqual(repoOf(v), theirs == null ? null : {owner: theirs.owner, name: theirs.repo}, JSON.stringify(v));
  }
});

test('a login is taken exactly when ch-access-github\'s authorLoginOf gives it back', () => {
  for (const v of LOGINS) assert.strictEqual(loginOk(v), github.authorLoginOf({login: v}) === v, JSON.stringify(v));
});

// fileCommits' own path and time rules aren't exported: its handler and lib/input.js are pinned by their sha256
// (test/github-part.sha256), so a part whose rules moved fails here, and lib/github.js's paths are held to the rule
// below, which is its handler's.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {pathOk} = require('../lib/repo-setting');
const PART = path.join(__dirname, '..', 'node_modules', '@countinghouse', 'ch-access-github');

test('the GitHub part loaded is the pinned one: its fileCommits handler and its input rules', () => {
  const pins = fs.readFileSync(path.join(__dirname, 'github-part.sha256'), 'utf8').trim().split('\n').map((l) => l.split(/\s+/));
  assert.deepStrictEqual(pins.map((p) => p[1]).sort(), ['handlers/githubService/fileCommits.js', 'lib/input.js']);
  for (const [sha, file] of pins) {
    assert.ok(crypto.createHash('sha256').update(fs.readFileSync(path.join(PART, file))).digest('hex') === sha,
      `${file} of the GitHub part differs from its pin: check its rules against lib/github.js, then move the pin`);
  }
});

test('a path is taken as fileCommits\' handler takes it', () => {
  const PATHS = [['src/a.js', true], ['a.js', true], ['/a.js', false], ['./a.js', false], ['a/../b.js', false], ['a//b.js', false],
    ['a\\b.js', false], ['a\tb.js', false], ['a b.js', false], ['', false], ['x'.repeat(512), true], ['x'.repeat(513), false],
    ['src/a b.js', true], [null, false]];
  for (const [p, ok] of PATHS) assert.strictEqual(pathOk(p, 512), ok, JSON.stringify(p));
});
