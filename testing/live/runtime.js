'use strict';
// The live driver's runtime: the package as packed, with its parts as installed, in the runtime this
// repository pins (stdio, --workerThread, --moduleSandbox enforce), as test/e2e.test.js starts it. Each key is read
// from the file the run's config names and goes only into the runtime's environment, under the variable its part
// declares: never printed, never written. Nothing account-specific is here: the org, the team and the key files come
// from the config.
//   const rt = await startRun({home, config: {sentryOrg, linearTeam, settings, credentials: {sentry, linear, github}}, originMap});
//   const answer = await rt.run({projects: [...], days: 1});
//   await stopRun(rt);
// originMap ({sentry: url, ...}) is for the driver's own tests: each remote is moved to an .invalid origin in the
// packed copy and mapped to the url given (--remoteOriginMap, an acceptance-run option). A live run passes none.
const fs = require('node:fs');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');

const REPO = path.join(__dirname, '..', '..');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const SCOPE = path.join(REPO, 'node_modules', '@countinghouse');
const RUNTIME = path.dirname(require.resolve('countinghouse/package.json', {paths: [REPO]}));
const ENTRY = path.join(RUNTIME, 'bin', 'countinghouse-stdio.js');
const PARTS = fs.readdirSync(SCOPE).sort();
const PART_OF = {sentry: 'ch-access-sentry', linear: 'ch-access-linear', github: 'ch-access-github'};
const REMOTES = Object.fromEntries(Object.entries(PART_OF).map(([name, part]) => {
  const pkg = JSON.parse(fs.readFileSync(path.join(SCOPE, part, 'package.json'), 'utf8'));
  const r = (pkg.countinghouse.remotes || [])[0];
  if (r == null || r.credential == null) throw new Error(`${part} declares no remote with a credential`);
  const credential = typeof r.credential === 'string' ? {env: r.credential} : r.credential;
  return [name, {part, url: r.url, env: credential.env, scheme: credential.scheme || 'Bearer', tools: r.tools}];
}));
const REQUEST_TIMEOUT_S = 60;

const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f, JSON.stringify(v), {mode: 0o600}); };

// the files npm packs of a package folder, copied as they are
function copyPacked(src, dst) {
  const cli = /npm-cli\.c?js$/.test(process.env.npm_execpath || '') ? process.env.npm_execpath : null;
  const npm = cli ? [process.execPath, [cli]] : ['npm', []];
  const packed = spawnSync(npm[0], [...npm[1], 'pack', '--dry-run', '--json', '--ignore-scripts'], {cwd: src, encoding: 'utf8', shell: !cli && process.platform === 'win32'});
  if (packed.status !== 0) throw new Error(`npm pack --dry-run failed in ${path.basename(src)}`);
  for (const {path: f} of JSON.parse(packed.stdout)[0].files) {
    fs.mkdirSync(path.dirname(path.join(dst, f)), {recursive: true});
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
  }
  return dst;
}

const mappedUrl = (name) => `https://${name}-live.invalid${new URL(REMOTES[name].url).pathname}`;

function build(home, originMap) {
  const packs = path.join(home, 'packs');
  // (made anew at each start: a file or a part an earlier copy held and this one doesn't is gone)
  fs.rmSync(packs, {recursive: true, force: true});
  const sc = copyPacked(REPO, path.join(packs, PKG.name.split('/').pop()));
  const parts = PARTS.map((part) => {
    const dir = copyPacked(path.join(SCOPE, part), path.join(packs, part));
    const name = Object.keys(PART_OF).find((n) => PART_OF[n] === part);
    if (name != null && originMap != null) {
      const pj = path.join(dir, 'package.json');
      const pkg = JSON.parse(fs.readFileSync(pj, 'utf8'));
      pkg.countinghouse.remotes[0].url = mappedUrl(name);
      fs.writeFileSync(pj, JSON.stringify(pkg));
    }
    return dir;
  });
  return {packs, sc, parts};
}

function keysOf(credentials) {
  const keys = {};
  for (const [name, file] of Object.entries(credentials || {})) {
    if (!Object.hasOwn(REMOTES, name)) throw new Error(`the package has no part for remote ${name}`);
    let key = '';
    try { key = fs.readFileSync(file, 'utf8').trim(); } catch (e) { throw new Error(`the ${name} key file can't be read (${e.code || e.name})`); }
    if (key === '') throw new Error(`the ${name} key file is empty`);
    keys[name] = key;
  }
  return keys;
}

async function startRun({home, config, originMap = null}) {
  const keys = keysOf(config.credentials);
  const {packs, sc, parts} = build(home, originMap);
  const originOf = (name) => new URL(originMap != null ? mappedUrl(name) : REMOTES[name].url).origin;
  const allowance = path.join(home, 'remote-credentials.json');
  writeJson(allowance, Object.fromEntries(Object.keys(REMOTES).map((n) => [originOf(n), [REMOTES[n].env]])));
  const settings = {...config.settings};
  const add = (pkg, k, v) => { if (v != null) settings[pkg] = {...settings[pkg], [k]: v}; };
  add('@countinghouse/ch-access-sentry', 'sentryOrg', config.sentryOrg);
  add('@countinghouse/ch-access-linear', 'linearTeam', config.linearTeam);
  const settingsFile = path.join(home, 'module-settings.json');
  writeJson(settingsFile, settings);
  const env = {...process.env};
  for (const r of Object.values(REMOTES)) delete env[r.env];
  delete env.COUNTINGHOUSE_ACCEPTANCE;
  for (const [name, key] of Object.entries(keys)) env[REMOTES[name].env] = key;
  const mapArgs = [];
  if (originMap != null) {
    env.COUNTINGHOUSE_ACCEPTANCE = '1';
    for (const [name, url] of Object.entries(originMap)) mapArgs.push('--remoteOriginMap', `${originOf(name)}=${url}`);
  }
  const child = spawn(process.execPath, [ENTRY, '--workerThread', '--moduleSandbox', 'enforce', '--store', 'local',
    '--storePath', path.join(home, 'store'), '--modulePath', path.join(home, 'modules'), '--moduleDataPath', path.join(home, 'module_data'),
    '--modulesRoot', packs, '--loadModule', sc, ...parts.flatMap((p) => ['--partDir', p]), '--requestTimeout', String(REQUEST_TIMEOUT_S),
    '--remoteCredentials', allowance, '--moduleSettings', settingsFile, ...mapArgs],
  {env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32'});
  const rt = {child, err: '', home};
  try {
    return await ready(rt);
  } catch (e) {
    await stopRun(rt);
    throw e;
  }
}

async function ready(rt) {
  const {child} = rt;
  let partial = '';
  const waiting = new Map();
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.once('error', (e) => {
    rt.failed = e;
    for (const settle of waiting.values()) settle(null, new Error(`the runtime could not be started: ${e.message}`));
    waiting.clear();
  });
  child.once('exit', (code, signal) => {
    for (const settle of waiting.values()) settle(null, new Error(`the runtime exited (${code}, ${signal})`));
    waiting.clear();
  });
  // (the runtime's last 8 KB of standard error, kept in memory for the driver's own checks)
  child.stderr.on('data', (d) => {
    const seen = rt.err + d;
    if (/module sandbox: mode enforce/.test(seen)) rt.enforced = true;
    if (/countinghouse ready/.test(seen)) rt.isReady = true;
    rt.err = seen.slice(-8192);
  });
  child.stdout.on('data', (d) => {
    const lines = (partial + d).split('\n');
    partial = lines.pop();
    for (const l of lines) {
      let m = null;
      try { m = JSON.parse(l); } catch { continue; }
      if (m != null && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    }
  });
  const until = Date.now() + 60000;
  while (rt.isReady !== true && Date.now() < until && child.exitCode == null && rt.failed == null) await new Promise((r) => setTimeout(r, 100));
  if (rt.isReady !== true) throw new Error('the runtime did not say it is ready');
  let id = 1;
  const request = (method, params) => new Promise((resolve, reject) => {
    const n = id++;
    const timer = setTimeout(() => { waiting.delete(n); reject(new Error(`no answer to ${method}`)); }, (REQUEST_TIMEOUT_S + 30) * 1000);
    waiting.set(n, (m, e) => { clearTimeout(timer); if (e) reject(e); else resolve(m); });
    if (rt.failed != null || child.exitCode != null || child.signalCode != null) { waiting.get(n)(null, new Error('the runtime exited')); waiting.delete(n); return; }
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: n, method, params}) + '\n');
  });
  const meta = {'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}};
  const listed = await request('tools/list', {_meta: meta});
  if (listed.result == null) throw new Error('tools/list gave no result');
  rt.tools = listed.result.tools.map((t) => t.name);
  rt.call = async (name, args) => {
    const r = await request('tools/call', {name, arguments: args, _meta: meta});
    if (r.result == null) throw new Error(`${name} gave no result`);
    return r.result;
  };
  rt.run = (args) => rt.call('sentry_to_linear', args);
  return rt;
}

// the runtime and everything it started: its process group, off Windows (SIGTERM, then after 10 s SIGKILL)
async function stopRun(rt) {
  if (rt == null || rt.child.pid == null) return;
  const {child} = rt;
  const done = child.exitCode != null || child.signalCode != null;
  const exited = done ? Promise.resolve() : new Promise((resolve) => child.once('exit', resolve));
  const signal = (sig) => {
    if (process.platform === 'win32') { if (!done) child.kill(sig); return; }
    try { process.kill(-child.pid, sig); } catch { /* the group is gone */ }
  };
  child.stdin.end();
  signal('SIGTERM');
  let timer = null;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), 10000); });
  if (await Promise.race([exited, late]) === 'late') { signal('SIGKILL'); await exited; }
  clearTimeout(timer);
}

module.exports = {startRun, stopRun, ready, REMOTES};
