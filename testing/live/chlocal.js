'use strict';
// The walk's ch-local, as a user has it: installed by npx at the release candidate with pack 1, pack 2 added by
// install --pack, each key stored by its credentials add (the key piped on standard input, read from its file, never
// printed), each setting set by its settings set at the user's own terminal (its question answered there), and the
// server started as a client starts it (start --stdio: a runtime of its own, which exits when its standard input
// closes). The home is the user's own default, or COUNTINGHOUSE_HOME when --home names one.
//   const cl = chLocal({home, env, platform});
//   await cl.install(rc); await cl.addCredential(module, keyFile); await cl.setSetting(module, name, value);
//   const rt = await cl.start(); await rt.run(args) (the tool's result); await cl.stop(rt); await cl.stopAll();
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const PACK1 = 'ci-failure-triage';
const PACK2 = 'sentry-to-linear';
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const STEP_TIMEOUT_MS = 2 * 60 * 1000;

// the home ch-local uses: COUNTINGHOUSE_HOME when set, else its default (lib/home.js defaultHome)
function homeOf({home, env, platform, homedir}) {
  if (home != null) return home;
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || '', 'countinghouse');
  return path.posix.join(homedir(), '.countinghouse');
}

// the origin a module installed in the home declares for its key: its remote with a credential, as ch-local reads it
// (its package.json in the module store, at the version the home's record holds)
function declaredOrigin(home, module, readFile = fs.readFileSync) {
  const name = `@countinghouse/${module}`;
  const record = JSON.parse(readFile(path.join(home, 'modules.json'), 'utf8'));
  const v = record.modules != null && record.modules[name] != null ? record.modules[name].version : null;
  if (typeof v !== 'string') throw new Error(`the home holds no ${module}`);
  const pkg = JSON.parse(readFile(path.join(home, 'module-store', '@countinghouse', module, v, 'package.json'), 'utf8'));
  const remotes = pkg.countinghouse != null && Array.isArray(pkg.countinghouse.remotes) ? pkg.countinghouse.remotes : [];
  const r = remotes.find((x) => x != null && x.credential != null);
  if (r == null || typeof r.url !== 'string') throw new Error(`${module} declares no remote for a key`);
  return new URL(r.url).origin;
}

const exitWhy = (what, r) => (r.error != null ? `${what} could not run (${r.error.code || r.error.name})` : r.status === null ? `${what} was stopped` : `${what} exited ${r.status}`);

function chLocal({home = null, env = process.env, platform = process.platform, homedir = require('node:os').homedir,
  spawnSync = childProcess.spawnSync, spawn = childProcess.spawn, readFile = fs.readFileSync, node = process.execPath, npx = platform === 'win32' ? 'npx.cmd' : 'npx',
  out = {stdout: process.stdout, stderr: process.stderr}, stopRun = (rt) => require('./runtime').stopRun(rt)} = {}) {
  const where = homeOf({home, env, platform, homedir});
  const runEnv = home != null ? {...env, COUNTINGHOUSE_HOME: home} : {...env};
  const launcher = path.join(where, 'bin', 'ch-local.js');
  // (output captured, never printed: a step says only whether it passed)
  const quiet = {env: runEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']};
  // (the servers started and not yet stopped: an interrupted walk stops them)
  const live = new Set();
  const cl = {
    home: where,
    async install(rc) {
      const a = spawnSync(npx, ['--yes', `@countinghouse/ch-local@${rc}`, 'install', '--pack', PACK1], {...quiet, timeout: INSTALL_TIMEOUT_MS, shell: platform === 'win32'});
      if (a.status !== 0) return {ok: false, why: exitWhy(`installing ch-local ${rc} with ${PACK1}`, a)};
      const b = spawnSync(node, [launcher, 'install', '--pack', PACK2], {...quiet, timeout: INSTALL_TIMEOUT_MS});
      if (b.status !== 0) return {ok: false, why: exitWhy(`adding ${PACK2}`, b)};
      return {ok: true};
    },
    async addCredential(module, keyFile) {
      const origin = declaredOrigin(where, module, readFile);
      const key = String(readFile(keyFile, 'utf8')).trim();
      const r = spawnSync(node, [launcher, 'credentials', 'add', module, '--to', origin], {...quiet, stdio: ['pipe', 'pipe', 'pipe'], input: `${key}\n`, timeout: STEP_TIMEOUT_MS});
      return r.status === 0 ? {ok: true} : {ok: false, why: exitWhy(`storing ${module}'s key`, r)};
    },
    // (ch-local asks when its standard input is a terminal: the question is the user's to answer, in their own time;
    // what it prints is shown through mask)
    setSetting(module, name, value, mask) {
      return new Promise((resolve) => {
        const child = spawn(node, [launcher, 'settings', 'set', `${module}.${name}`, value], {env: runEnv, stdio: ['inherit', 'pipe', 'pipe']});
        for (const s of ['stdout', 'stderr']) {
          child[s].setEncoding('utf8');
          child[s].on('data', (d) => out[s].write(mask(d)));
        }
        child.once('error', (error) => resolve({ok: false, why: exitWhy(`setting ${module}.${name}`, {error})}));
        child.once('close', (status) => resolve(status === 0 ? {ok: true} : {ok: false, why: exitWhy(`setting ${module}.${name}`, {status})}));
      });
    },
    // (spoken to as runtime.js speaks to the runtime it starts; stopped with its process group)
    async start() {
      const {ready} = require('./runtime');
      const child = spawn(node, [launcher, 'start', '--stdio'], {env: runEnv, stdio: ['pipe', 'pipe', 'pipe'], detached: platform !== 'win32'});
      const rt = {child, err: '', home: where};
      live.add(rt);
      try {
        return await ready(rt);
      } catch (e) {
        await cl.stop(rt);
        throw e;
      }
    },
    async stop(rt) { live.delete(rt); await stopRun(rt); },
    async stopAll() { for (const rt of [...live]) await cl.stop(rt); },
  };
  return cl;
}

module.exports = {chLocal, homeOf, declaredOrigin, PACK1, PACK2};
