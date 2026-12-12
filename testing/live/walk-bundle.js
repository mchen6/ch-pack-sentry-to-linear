#!/usr/bin/env node
'use strict';
// The walk's bundle: this repository at the release tag with its modules installed by npm ci, and the fixture app's
// bin/ and lib/ in fixture/. Every file is listed; anything beyond the checkout, its modules and the fixture is refused,
// as is any file named as one of the walk's key files.
//
//   node testing/live/walk-bundle.js --tag <tag> --fixture <fixture checkout> --fixture-commit <commit> --out <new folder>
//
// The fixture app must be at the commit named, with nothing changed: checked before anything is made.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const {fixtureAt} = require('./fixture-at');
const {KEY_FILES} = require('./walk-cli');

const KEY_NAMES = Object.values(KEY_FILES);
const FIXTURE_PARTS = ['bin', 'lib'];

const no = (why) => ({ok: false, why});
const slash = (p) => p.split(path.sep).join('/');

const PLAIN_MODES = ['100644', '100755'];

// every file and link under the bundle, '/'-separated; a link must stay inside the bundle
function listAll(root) {
  const realRoot = fs.realpathSync(root);
  const files = [];
  const walk = (dir, rel) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const r = rel === '' ? name : `${rel}/${name}`;
      const st = fs.lstatSync(full);
      if (st.isDirectory()) { const bad = walk(full, r); if (bad != null) return bad; continue; }
      if (st.isSymbolicLink()) {
        let target = null;
        try { target = fs.realpathSync(full); } catch { target = null; }
        if (target == null || !(target === realRoot || target.startsWith(realRoot + path.sep))) return {why: `the bundle's ${r} links out of the bundle`};
      } else if (!st.isFile()) {
        return {why: `the bundle's ${r} is not a plain file, folder or link`};
      }
      files.push(r);
    }
    return null;
  };
  const bad = walk(root, '');
  return bad != null ? bad : {files: files.sort()};
}

// a refused or failed build removes what it made in the out folder (an out folder that was there, empty, is kept);
// interrupted during npm ci, it can leave its temporary index folder
function makeBundle(opts, io = {}) {
  const {tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-p2-bundle-'))} = io;
  const made = [];
  const existed = fs.existsSync(opts.out);
  const fresh = !existed || fs.readdirSync(opts.out).length === 0;
  let r = null;
  try {
    r = bundleIn(opts, {run: io.run || spawnSync, tmpdir: () => { const d = tmpdir(); made.push(d); return d; }});
    return r;
  } finally {
    for (const d of made) fs.rmSync(d, {recursive: true, force: true});
    if (fresh && (r == null || !r.ok) && fs.existsSync(opts.out)) {
      if (existed) for (const name of fs.readdirSync(opts.out)) fs.rmSync(path.join(opts.out, name), {recursive: true, force: true});
      else fs.rmSync(opts.out, {recursive: true, force: true});
    }
  }
}

function bundleIn({repo, tag, fixtureDir, fixtureCommit, out}, {run, tmpdir}) {
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) return no('the out folder is not new');
  const git = (dir, args, o = {}) => run('git', ['-C', dir, ...args], {encoding: 'utf8', ...o});
  const c = git(repo, ['rev-parse', '--verify', '--quiet', `${tag}^{commit}`]);
  if (c.status !== 0) return no(`the tag ${tag} is not a commit of the repository`);
  const commit = c.stdout.trim();
  const at = fixtureAt({dir: fixtureDir, commit: fixtureCommit}, run);
  if (at.why != null) return no(at.why);
  const ls = git(repo, ['ls-tree', '--name-only', commit]);
  if (ls.status !== 0) return no(`git ls-tree exited ${ls.status}`);
  const top = new Set(ls.stdout.split('\n').map((l) => l.trim()).filter(Boolean));
  fs.mkdirSync(out, {recursive: true});
  // (the checkout goes through an index of its own, so the repository's own index and work tree stay as they are)
  const env = {...process.env, GIT_INDEX_FILE: path.join(tmpdir(), 'index')};
  const rt = git(repo, ['read-tree', commit], {env});
  if (rt.status !== 0) return no(`git read-tree exited ${rt.status}`);
  const co = git(repo, ['checkout-index', '--all', '--force', `--prefix=${slash(out)}/`], {env});
  if (co.status !== 0) return no(`git checkout-index exited ${co.status}`);
  const npm = run('npm', ['ci'], {cwd: out, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32'});
  if (npm.status !== 0) return no(`npm ci exited ${npm.status}`);
  // the fixture's bin/ and lib/ as its commit holds them, through an index of its own: nothing its work tree holds
  // beyond the commit (an ignored file, say) comes in
  const tree = git(fixtureDir, ['ls-tree', '-r', fixtureCommit, '--', ...FIXTURE_PARTS]);
  if (tree.status !== 0) return no(`git ls-tree in the fixture exited ${tree.status}`);
  const files = [];
  for (const line of tree.stdout.split('\n').filter(Boolean)) {
    const [meta, p] = line.split('\t');
    if (!PLAIN_MODES.includes(meta.split(' ')[0])) return no(`the fixture's ${p} is not a plain file`);
    files.push(p);
  }
  if (files.length === 0) return no('the fixture\'s commit has no file in bin/ or lib/');
  const fenv = {...process.env, GIT_INDEX_FILE: path.join(tmpdir(), 'index')};
  const frt = git(fixtureDir, ['read-tree', fixtureCommit], {env: fenv});
  if (frt.status !== 0) return no(`git read-tree in the fixture exited ${frt.status}`);
  const fco = git(fixtureDir, ['checkout-index', '--force', `--prefix=${slash(out)}/fixture/`, '--', ...files], {env: fenv});
  if (fco.status !== 0) return no(`git checkout-index in the fixture exited ${fco.status}`);
  const listed = listAll(out);
  if (listed.why != null) return no(listed.why);
  for (const f of listed.files) {
    const [first, second] = f.split('/');
    if (KEY_NAMES.includes(f.split('/').pop())) return no(`the bundle holds ${f}, named as a walk key file`);
    const known = top.has(first) || first === 'node_modules' || (first === 'fixture' && FIXTURE_PARTS.includes(second));
    if (!known) return no(`the bundle holds ${f}, which is not the checkout's, its modules or the fixture`);
  }
  return {ok: true, commit, fixtureCommit, files: listed.files};
}

function main(argv, print = (t) => process.stdout.write(`${t}\n`)) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = {'--tag': 'tag', '--fixture': 'fixtureDir', '--fixture-commit': 'fixtureCommit', '--out': 'out'}[argv[i]];
    if (k == null || argv[i + 1] == null) { o.bad = true; break; }
    o[k] = argv[i + 1];
  }
  if (o.bad || o.tag == null || o.fixtureDir == null || o.fixtureCommit == null || o.out == null) {
    print('Usage: node testing/live/walk-bundle.js --tag <tag> --fixture <fixture checkout> --fixture-commit <commit> --out <new folder>');
    return 2;
  }
  const r = makeBundle({repo: path.join(__dirname, '..', '..'), tag: o.tag, fixtureDir: path.resolve(o.fixtureDir), fixtureCommit: o.fixtureCommit, out: path.resolve(o.out)});
  if (!r.ok) { print(`Not made: ${r.why}.`); return 1; }
  for (const f of r.files) print(f);
  print(`Made ${path.resolve(o.out)}: ${r.files.length} files; the scenario at ${o.tag} (${r.commit}), the fixture at ${r.fixtureCommit}.`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = {makeBundle, main, KEY_NAMES};
