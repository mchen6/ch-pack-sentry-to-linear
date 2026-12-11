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
