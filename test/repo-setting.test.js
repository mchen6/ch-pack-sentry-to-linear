'use strict';
// The githubRepos setting, parsed: each Sentry project's repository and the folder its stack trace paths start from.
// Anything malformed makes the whole setting unreadable, never a part of it used.
const test = require('node:test');
const assert = require('node:assert');
const {parseRepos, repoOf, loginOk, MAX_LENGTH} = require('../lib/repo-setting');

const entriesOf = (r) => Object.fromEntries([...r.entries].map(([k, v]) => [k, v]));

test('unset or empty: no entry, and the setting is not unreadable', () => {
  for (const v of [undefined, null, '']) {
    const r = parseRepos(v);
    assert.strictEqual(r.state, 'unset', JSON.stringify(v));
  }
});

test('one entry, several entries, and a folder after a colon', () => {
  const r = parseRepos('acme-api=acme-example/api; web=acme-example/web.app:src/client; jobs=a-/x_y.z');
  assert.strictEqual(r.state, 'ok');
  assert.deepStrictEqual(entriesOf(r), {
    'acme-api': {repo: 'acme-example/api', prefix: null},
    web: {repo: 'acme-example/web.app', prefix: 'src/client'},
    jobs: {repo: 'a-/x_y.z', prefix: null}
  });
});

test('anything malformed makes the whole setting unreadable, never a part of it used', () => {
  const bad = [
    'acme-api', 'acme-api=', '=acme-example/api', 'acme-api=acme-example', 'acme-api=acme-example/api/x',
    'Acme-api=acme-example/api', '-x=acme-example/api', `${'a'.repeat(51)}=acme-example/api`,
    'acme-api=-acme/api', `acme-api=${'o'.repeat(40)}/api`, 'acme-api=acme-example/.', 'acme-api=acme-example/..',
    `acme-api=acme-example/${'n'.repeat(101)}`, 'acme-api=acme_example/api', 'acme-api=acme-example/a b',
    'acme-api=acme-example/api:', 'acme-api=acme-example/api:/src', 'acme-api=acme-example/api:src/', 'acme-api=acme-example/api:src//x',
    'acme-api=acme-example/api:./src', 'acme-api=acme-example/api:src/../x', 'acme-api=acme-example/api:src\\x', 'acme-api=acme-example/api:a\u2028b',
    `acme-api=acme-example/api:${'p'.repeat(501)}`,
    'acme-api=acme-example/api; ', '; acme-api=acme-example/api', 'acme-api=acme-example/api;; web=acme-example/web',
    'acme-api =acme-example/api', 'acme-api= acme-example/api', 'acme-api=acme-example /api', 'acme-api=acme-example/api :src',
    'acme-api=acme-example/api\u00a0', 'a=x/y: src', 'a=x/y:\tsrc', 'a=x/y:s/ rc', 'a=x/y:s /rc',
    'acme-api=acme-example/api; acme-api=acme-example/other',
    'acme-api=acme-example/api; web', 'a'.repeat(MAX_LENGTH + 1), 42, {}, ['acme-api=acme-example/api']
  ];
  for (const v of bad) assert.strictEqual(parseRepos(v).state, 'unreadable', JSON.stringify(v));
});

test('spaces and tabs around a ";" and at the ends are ignored; inside an entry none is', () => {
  for (const v of ['a=x/y;b=x/z', 'a=x/y ; b=x/z ', ' a=x/y;\tb=x/z', 'a=x/y  ;  b=x/z']) {
    const r = parseRepos(v);
    assert.strictEqual(r.state, 'ok', JSON.stringify(v));
    assert.deepStrictEqual(entriesOf(r), {a: {repo: 'x/y', prefix: null}, b: {repo: 'x/z', prefix: null}}, JSON.stringify(v));
  }
  for (const v of ['a=x /y', 'a =x/y', 'a=x/ y']) assert.strictEqual(parseRepos(v).state, 'unreadable', JSON.stringify(v));
});

test('at most 1024 characters: a setting of exactly that length is read', () => {
  const head = 'acme-api=acme-example/api:';
  const v = head + 'p'.repeat(MAX_LENGTH - head.length);
  assert.strictEqual(v.length, MAX_LENGTH);
  assert.strictEqual(parseRepos(v).state, 'unreadable', 'a folder over 500 characters is still refused');
  assert.strictEqual(parseRepos(`acme-api=acme-example/api:${'p'.repeat(500)}`).state, 'ok', 'a folder of 500 characters is read');
  const many = Array.from({length: 40}, (_, i) => `p${i}=acme-example/r${i}`).join('; ');
  assert.ok(many.length <= MAX_LENGTH);
  assert.strictEqual(parseRepos(many).entries.size, 40);
  let over = many;
  for (let i = 40; over.length <= MAX_LENGTH; i++) over += `; p${i}=acme-example/r${i}`;
  assert.strictEqual(parseRepos(over).state, 'unreadable', `well-formed but ${over.length} characters`);
  const astral = Array.from({length: 4}, (_, i) => `p${i}=acme-example/r:${'\u{1F600}'.repeat(200)}`).join(';');
  assert.ok([...astral].length <= MAX_LENGTH && astral.length > MAX_LENGTH);
  assert.strictEqual(parseRepos(astral).state, 'ok', 'counted in code points, as the runtime counts a setting\'s length');
});

test('a repository given as "owner/name": the same grammar as the setting\'s, else null', () => {
  assert.deepStrictEqual(repoOf('acme-example/api'), {owner: 'acme-example', name: 'api'});
  assert.deepStrictEqual(repoOf(`${'o'.repeat(39)}/${'n'.repeat(100)}`), {owner: 'o'.repeat(39), name: 'n'.repeat(100)});
  for (const v of ['acme-example', 'acme-example/api/x', '-a/api', 'a/..', 'a/.', `${'o'.repeat(40)}/api`, 'a_b/api', ' a/api', 'a/api ', null, 7]) {
    assert.strictEqual(repoOf(v), null, JSON.stringify(v));
  }
});

test('a commit\'s author login: GitHub\'s login grammar, an enterprise suffix and a bot\'s "[bot]" included', () => {
  for (const v of ['jdoe', 'jdoe_acme', 'a-', 'a--b', 'dependabot[bot]', 'jdoe_acme[bot]', 'x'.repeat(39), `${'x'.repeat(39)}[bot]`]) {
    assert.strictEqual(loginOk(v), true, v);
  }
  for (const v of ['', '-a', 'a_b', 'a_toolongcode', 'x'.repeat(40), '@jdoe', 'j doe', 'jdoe[bot][bot]', '[bot]', 'jdoe@example.invalid', null, 5]) {
    assert.strictEqual(loginOk(v), false, JSON.stringify(v));
  }
});

test('the setting\'s declaration: its length bound is the parser\'s, and its description\'s example is read', () => {
  const declared = require('../package.json').countinghouse.settings.githubRepos;
  assert.strictEqual(declared.maxLength, MAX_LENGTH);
  const example = /: (.+)\. Separate entries with/.exec(declared.description);
  assert.ok(example != null, 'the description gives an example');
  const r = parseRepos(example[1]);
  assert.strictEqual(r.state, 'ok');
  assert.deepStrictEqual(entriesOf(r), {'acme-api': {repo: 'acme-example/api', prefix: null}, web: {repo: 'acme-example/web', prefix: 'src'}});
});

test('the githubRepo input\'s bound is the longest value repoAndFolder takes', () => {
  const {repoAndFolder} = require('../lib/repo-setting');
  const longest = `${'o'.repeat(39)}/${'r'.repeat(100)}:${'f'.repeat(500)}`;
  assert.ok(repoAndFolder(longest) !== null, 'the longest repository and folder are taken');
  assert.strictEqual(repoAndFolder(`${longest}f`), null);
  const input = require('../schema.json');
  const bound = JSON.stringify(input).match(/"githubRepo":\{[^}]*"maxLength":(\d+)/);
  assert.ok(bound !== null, 'schema.json gives githubRepo a maxLength');
  assert.strictEqual(Number(bound[1]), longest.length);
});

test('the setting texts hold no character ch-local shows as "?" in module text (its shell characters and curly quotes, and controls)', () => {
  // (ch-local lib/command-line.js UNSAFE: these are shown as "?" on purpose, so a text that needs one reads wrong)
  const SHOWN_AS_QUESTION = /["`$\\%!^‘-‟]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
  const settings = require('../package.json').countinghouse.settings;
  for (const [name, s] of Object.entries(settings)) {
    for (const field of ['title', 'description']) {
      if (typeof s[field] === 'string') assert.ok(!SHOWN_AS_QUESTION.test(s[field]), `${name}.${field}: ${s[field]}`);
    }
  }
  assert.ok(settings.githubRepos.description.includes(' Separate entries with a semicolon. '), settings.githubRepos.description);
});
