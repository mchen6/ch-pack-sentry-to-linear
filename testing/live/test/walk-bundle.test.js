'use strict';
// The walk's bundle, on a fake git and npm: this repository at the tag with its modules installed, and the fixture app's
// bin/ and lib/ in fixture/; every file listed, and anything else refused.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {makeBundle, main} = require('../walk-bundle');
const tmpDir = require('./tmp-dirs').tmpDirs();

const put = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, text); };
const TAG_COMMIT = 'a'.repeat(40);
const FIXTURE_COMMIT = 'f'.repeat(40);

// the fixture's work tree holds more than its commit: an ignored lib/.env, its tests and its modules
function fixture() {
  const dir = tmpDir('ch-p2-bundle-fixture-');
  put(path.join(dir, 'bin', 'raise.js'));
  put(path.join(dir, 'lib', 'sets.js'));
  put(path.join(dir, 'lib', '.env'), 'NOT_A_KEY=fake');
  put(path.join(dir, 'test', 'sets.test.js'));
  put(path.join(dir, 'node_modules', 'dev', 'index.js'));
  return dir;
}
const PLAIN_TREE = [['100755', 'bin/raise.js'], ['100644', 'lib/sets.js']];

// git answers the tag, its top-level names, and the fixture's commit, status and tree; checkout-index puts the
// checkout, or the fixture's named files, in place; npm ci puts in node_modules (and, when asked, something more)
function fakeRun({tagFound = true, npmStatus = 0, npmAlso = null, fixtureHead = FIXTURE_COMMIT, fixtureStatus = '', fixtureTree = PLAIN_TREE} = {}) {
  const runs = [];
  const run = (cmd, args, o = {}) => {
    runs.push({cmd, args, o});
    const sub = cmd === 'git' ? args[2] : args[0];
    const inRepo = cmd === 'git' && args[1] === '/repo';
    if (cmd === 'git' && sub === 'rev-parse') {
      if (!inRepo) return {status: 0, stdout: `${fixtureHead}\n`};
      return tagFound ? {status: 0, stdout: `${TAG_COMMIT}\n`} : {status: 128, stdout: ''};
    }
    if (cmd === 'git' && sub === 'ls-tree') {
      if (inRepo) return {status: 0, stdout: 'lib\npackage.json\ntesting\n'};
      return {status: 0, stdout: fixtureTree.map(([mode, p]) => `${mode} blob ${'b'.repeat(40)}\t${p}\n`).join('')};
    }
    if (cmd === 'git' && sub === 'read-tree') return {status: 0, stdout: ''};
    if (cmd === 'git' && sub === 'checkout-index') {
      const prefix = args.find((a) => a.startsWith('--prefix=')).slice('--prefix='.length);
      if (!inRepo) { for (const p of args.slice(args.indexOf('--') + 1)) put(path.join(prefix, p)); return {status: 0, stdout: ''}; }
      put(path.join(prefix, 'package.json'), '{}');
      put(path.join(prefix, 'lib', 'texts.js'));
      put(path.join(prefix, 'testing', 'live', 'walk-cli.js'));
      return {status: 0, stdout: ''};
    }
    if (cmd === 'git' && sub === 'status') return {status: 0, stdout: fixtureStatus};
    if (cmd === 'npm') {
      put(path.join(o.cwd, 'node_modules', 'countinghouse', 'package.json'), '{}');
      if (typeof npmAlso === 'function') npmAlso(o.cwd);
      else if (npmAlso != null) put(path.join(o.cwd, npmAlso));
      return {status: npmStatus, stdout: ''};
    }
    throw new Error(`no fake for ${cmd} ${sub}`);
  };
  return {run, runs};
}
const newOut = () => path.join(tmpDir('ch-p2-bundle-out-'), 'bundle');
const ioOf = (f) => ({run: f.run, tmpdir: () => tmpDir('ch-p2-bundle-index-')});

test('the bundle is the checkout at the tag, its modules from npm ci, and the fixture\'s bin/ and lib/ as its commit holds them, every file listed', () => {
  const out = newOut();
  const f = fakeRun();
  const fx = fixture();
  const r = makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fx, fixtureCommit: FIXTURE_COMMIT, out}, ioOf(f));
  assert.deepStrictEqual(r, {ok: true, commit: TAG_COMMIT, fixtureCommit: FIXTURE_COMMIT, files: [
    'fixture/bin/raise.js', 'fixture/lib/sets.js', 'lib/texts.js', 'node_modules/countinghouse/package.json', 'package.json', 'testing/live/walk-cli.js']});
  assert.deepStrictEqual(f.runs.map((x) => (x.cmd === 'git' ? `git ${x.args[2]}` : `${x.cmd} ${x.args[0]}`)),
    ['git rev-parse', 'git rev-parse', 'git status', 'git ls-tree', 'git read-tree', 'git checkout-index', 'npm ci', 'git ls-tree', 'git read-tree', 'git checkout-index']);
  assert.ok(f.runs[0].args.includes('v0.2.0^{commit}'));
  // the checkout goes through an index of its own, never the repository's
  const index = f.runs[4].o.env.GIT_INDEX_FILE;
  assert.ok(typeof index === 'string' && !index.startsWith('/repo'));
  assert.strictEqual(f.runs[5].o.env.GIT_INDEX_FILE, index);
  assert.strictEqual(fs.existsSync(path.dirname(index)), false, 'the index\'s folder is removed');
  assert.strictEqual(f.runs[6].o.cwd, out);
  // the fixture's files come from its commit, through an index of its own, never from its work tree
  assert.deepStrictEqual(f.runs.slice(7).map((x) => x.args[1]), [fx, fx, fx]);
  assert.deepStrictEqual(f.runs[7].args.slice(2), ['ls-tree', '-r', FIXTURE_COMMIT, '--', 'bin', 'lib']);
  assert.deepStrictEqual(f.runs[8].args.slice(2), ['read-tree', FIXTURE_COMMIT]);
  assert.notStrictEqual(f.runs[8].o.env.GIT_INDEX_FILE, index);
  assert.strictEqual(f.runs[9].o.env.GIT_INDEX_FILE, f.runs[8].o.env.GIT_INDEX_FILE);
  assert.deepStrictEqual(f.runs[9].args.slice(-3), ['--', 'bin/raise.js', 'lib/sets.js']);
  assert.strictEqual(fs.existsSync(path.dirname(f.runs[8].o.env.GIT_INDEX_FILE)), false);
});

test('an out folder that is not new, or a tag that is not there, is refused before anything is made', () => {
  const full = tmpDir('ch-p2-bundle-out-');
  put(path.join(full, 'old.txt'));
  const f = fakeRun();
  assert.deepStrictEqual(makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fixture(), fixtureCommit: FIXTURE_COMMIT, out: full}, ioOf(f)), {ok: false, why: 'the out folder is not new'});
  assert.deepStrictEqual(f.runs, []);
  assert.ok(fs.existsSync(path.join(full, 'old.txt')));
  const out = newOut();
  assert.deepStrictEqual(makeBundle({repo: '/repo', tag: 'v9.9.9', fixtureDir: fixture(), fixtureCommit: FIXTURE_COMMIT, out}, ioOf(fakeRun({tagFound: false}))),
    {ok: false, why: 'the tag v9.9.9 is not a commit of the repository'});
  assert.strictEqual(fs.existsSync(out), false);
});

test('a failed npm ci, or a fixture commit with no bin/ or lib/ file is refused, and what was made is removed', () => {
  const failed = newOut();
  assert.deepStrictEqual(makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fixture(), fixtureCommit: FIXTURE_COMMIT, out: failed}, ioOf(fakeRun({npmStatus: 1}))), {ok: false, why: 'npm ci exited 1'});
  assert.strictEqual(fs.existsSync(failed), false);
  assert.deepStrictEqual(makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fixture(), fixtureCommit: FIXTURE_COMMIT, out: newOut()}, ioOf(fakeRun({fixtureTree: []}))),
    {ok: false, why: 'the fixture\'s commit has no file in bin/ or lib/'});
  // (an out folder made empty beforehand is kept, emptied)
  const empty = tmpDir('ch-p2-bundle-out-');
  assert.deepStrictEqual(makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fixture(), fixtureCommit: FIXTURE_COMMIT, out: empty}, ioOf(fakeRun({npmStatus: 1}))), {ok: false, why: 'npm ci exited 1'});
  assert.deepStrictEqual(fs.readdirSync(empty), []);
});

test('a link or folder link in the fixture\'s commit, a stray top-level file, a file named as a walk key or a link out of the bundle is refused', () => {
  for (const mode of ['120000', '160000']) {
    assert.deepStrictEqual(makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fixture(), fixtureCommit: FIXTURE_COMMIT, out: newOut()}, ioOf(fakeRun({fixtureTree: [...PLAIN_TREE, [mode, 'lib/link.js']]}))),
      {ok: false, why: 'the fixture\'s lib/link.js is not a plain file'});
  }
  const stray = newOut();
  assert.deepStrictEqual(makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fixture(), fixtureCommit: FIXTURE_COMMIT, out: stray}, ioOf(fakeRun({npmAlso: 'stray.txt'}))),
    {ok: false, why: 'the bundle holds stray.txt, which is not the checkout\'s, its modules or the fixture'});
  assert.strictEqual(fs.existsSync(stray), false);
  assert.deepStrictEqual(makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fixture(), fixtureCommit: FIXTURE_COMMIT, out: newOut()}, ioOf(fakeRun({npmAlso: 'node_modules/x/linear-team'}))),
    {ok: false, why: 'the bundle holds node_modules/x/linear-team, named as a walk key file'});
  const outside = tmpDir('ch-p2-bundle-outside-');
  put(path.join(outside, 'f.js'));
  const linkOut = (dir) => { fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), {recursive: true}); fs.symlinkSync(path.join(outside, 'f.js'), path.join(dir, 'node_modules', '.bin', 'f')); };
  assert.deepStrictEqual(makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fixture(), fixtureCommit: FIXTURE_COMMIT, out: newOut()}, ioOf(fakeRun({npmAlso: linkOut}))),
    {ok: false, why: 'the bundle\'s node_modules/.bin/f links out of the bundle'});
});

test('a link inside the bundle, as npm makes in node_modules/.bin, is listed and kept', () => {
  const linkIn = (dir) => { fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), {recursive: true}); fs.symlinkSync(path.join('..', 'countinghouse', 'package.json'), path.join(dir, 'node_modules', '.bin', 'ch')); };
  const r = makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fixture(), fixtureCommit: FIXTURE_COMMIT, out: newOut()}, ioOf(fakeRun({npmAlso: linkIn})));
  assert.strictEqual(r.ok, true, r.why);
  assert.ok(r.files.includes('node_modules/.bin/ch'));
});

test('a fixture not at the expected commit, or with changes not committed, is refused before anything is made', () => {
  const other = 'e'.repeat(40);
  for (const [fake, why, commit = FIXTURE_COMMIT] of [[{fixtureHead: other}, `the fixture is at ${other}, not at the expected ${FIXTURE_COMMIT}`],
    [{fixtureStatus: ' M lib/sets.js\n'}, 'the fixture has changes not committed'], [{}, 'the expected fixture commit is missing or not a full commit id', 'fffffff']]) {
    const out = newOut();
    const f = fakeRun(fake);
    assert.deepStrictEqual(makeBundle({repo: '/repo', tag: 'v0.2.0', fixtureDir: fixture(), fixtureCommit: commit, out}, ioOf(f)), {ok: false, why});
    assert.ok(f.runs.every((x) => x.cmd === 'git' && ['rev-parse', 'status'].includes(x.args[2])), 'nothing but the checks ran');
    assert.strictEqual(fs.existsSync(out), false);
  }
});

test('the command needs the expected fixture commit, and says how to run it', () => {
  const said = [];
  const out = newOut();
  assert.strictEqual(main(['--tag', 'v0.2.0', '--fixture', '/fx', '--out', out], (t) => said.push(t)), 2);
  assert.deepStrictEqual(said, ['Usage: node testing/live/walk-bundle.js --tag <tag> --fixture <fixture checkout> --fixture-commit <commit> --out <new folder>']);
  assert.strictEqual(fs.existsSync(out), false);
});
