'use strict';
// The walk's one command, run from the walk's prepared folder: on Linux in the walk's own new user, on Windows with
// --home naming a new home folder under the user's own account (refused on any other system):
//   node walk-cli.js --rc <x.y.z> --keys <folder> --team <Linear team key> [--home <folder>] [--run-id <id>]
// The key folder holds the three files the walk's first step puts there (KEY_FILES), each the user's own and readable
// by them only. The walk's folder is this repository at the release candidate with its modules installed, and the
// fixture app's bin/ and lib/ in its fixture/ folder. The walk's record and send log go in walk-run/, beside the key
// folder. Every line it prints is a slot of walk-texts.json, through the guard: a line holding a key's text is
// not printed, and fails the walk. The Sentry org and projects show as the hidden slot's text in the values a line
// is filled with (the link to open and the clean-up command as they are) and in what ch-local prints while a setting
// is set. Interrupted, it stops the servers it started and says the clean-up. Exit 0: every check passed; 1: a check
// failed, or the walk was refused or stopped; 2: an option; 130: interrupted.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {runWalk, walkBlock} = require('./walk-run');

const KEY_FILES = {linear: 'linear-team', sentry: 'sentry-read', dsn: 'dsn-web'};
const USER = 'chwalk';
// (values hidden from what ch-local prints from this length, as the guard refuses them)
const HIDE_MIN = 4;

// -> the options, or {problem: the slot that says what is wrong}
function parseArgs(argv, platform = process.platform) {
  const opt = (name) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1]; };
  const o = {rc: opt('--rc'), keysDir: opt('--keys'), team: opt('--team'), home: opt('--home'), runId: opt('--run-id')};
  if (o.rc == null || o.keysDir == null || o.team == null) return {problem: 'usage'};
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/.test(o.rc)) return {problem: 'rcNotVersion'};
  if (platform === 'win32' && o.home == null) return {problem: 'homeNeeded'};
  if (platform !== 'win32' && o.home != null) return {problem: 'homeWindowsOnly'};
  return o;
}

// off Windows the walk runs as its own user, the one its clean-up removes, in that user's own home (the home ch-local
// and npx use comes from HOME) -> {slot, vars} | null
function checkUser({platform = process.platform, user, home, userHome} = {}) {
  if (platform === 'win32') return null;
  if (user === undefined) ({username: user, homedir: userHome} = os.userInfo());
  if (home === undefined) home = os.homedir();
  if (user !== USER) return {slot: 'notWalkUser', vars: {user, walkUser: USER}};
  if (path.resolve(home) !== path.resolve(userHome)) return {slot: 'notWalkHome', vars: {home, walkUser: USER}};
  return null;
}

// -> {code, file} when the key files are not as the walk's first step leaves them, or null
function checkKeys(dir, {platform = process.platform, uid = typeof process.getuid === 'function' ? process.getuid() : null} = {}) {
  for (const [k, file] of Object.entries(KEY_FILES)) {
    let st;
    try { st = fs.lstatSync(path.join(dir, file)); } catch { return {code: 'missing', file: k}; }
    if (!st.isFile()) return {code: 'notPlain', file: k};
    if (platform !== 'win32') {
      if (uid != null && st.uid !== uid) return {code: 'notYours', file: k};
      if ((st.mode & 0o077) !== 0) return {code: 'open', file: k};
      if ((st.mode & 0o400) === 0) return {code: 'unreadable', file: k};
    }
  }
  return null;
}

const homeFresh = (home) => !fs.existsSync(home) || (fs.statSync(home).isDirectory() && fs.readdirSync(home).length === 0);

const pad = (n) => String(n).padStart(2, '0');
const defaultRunId = (d) => `walk-${pad(d.getMonth() + 1)}${pad(d.getDate())}`;

// the clean-up the walk names at its end: the walk user removed with everything in its home, or on Windows the walk's folders
function cleanupOf({platform, home, keysDir, bundle, walkDir}) {
  if (platform !== 'win32') return `sudo userdel -r ${USER}`;
  return `Remove-Item -Recurse -Force ${[home, walkDir, keysDir, bundle].map((p) => `'${p}'`).join(', ')}`;
}

// the fixture app's marker, less the run id: the prefix its titles carry
function markerPrefixOf(fixtureDir) {
  const probe = 'marker-check';
  const made = require(path.join(fixtureDir, 'lib', 'sets.js')).setOf('e1', probe);
  const m = Array.isArray(made) && made[0] != null && made[0].spec != null ? made[0].spec.marker : null;
  if (typeof m !== 'string' || !m.endsWith(probe) || m.length === probe.length) throw new Error('the fixture app\'s marker does not end in the run id');
  return m.slice(0, -probe.length);
}

// say(slot, vars): the slot's text with its values, each but the raw ones through mask, printed through the guard
// -> false when the guard kept it back
function sayer({texts, guard, print, mask = (t) => t, raw = []}) {
  return (slot, vars = {}) => {
    if (!Object.prototype.hasOwnProperty.call(texts, slot)) throw new Error(`no slot ${slot}`);
    const value = (k) => (raw.includes(k) ? String(vars[k]) : mask(String(vars[k])));
    const text = texts[slot].replace(/\{([a-zA-Z]+)\}/g, (all, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? value(k) : all));
    try { print(guard.check(text)); return true; } catch (e) { print(e.message); return false; }
  };
}

// mask(text): each value of values() (the longest first) shown as the placeholder, in capitals too (a Sentry short id
// holds its project's name so)
function maskOf(values, placeholder) {
  return (text) => {
    let out = String(text);
    for (const v of values().filter((x) => typeof x === 'string' && x.length >= HIDE_MIN).sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), () => placeholder);
    return out;
  };
}

// the values a line shows as they are: the link the person opens, the clean-up command they run
const RAW = ['url', 'command'];

async function main(argv, {print = (t) => process.stdout.write(`${t}\n`), platform = process.platform, walkFn = walk, onInterrupt = null} = {}) {
  const texts = require('./walk-texts.json');
  const plain = sayer({texts, guard: {check: (t) => t}, print});
  // (the walk runs on Linux, or on Windows in a new home folder)
  if (platform !== 'linux' && platform !== 'win32') { plain('notOnThisSystem'); plain('failed'); return 1; }
  const o = parseArgs(argv, platform);
  const keysDir = o.keysDir != null ? path.resolve(o.keysDir) : null;
  const walkDir = keysDir != null ? path.join(path.dirname(keysDir), 'walk-run') : null;
  const bundle = path.join(__dirname, '..', '..');
  const {chLocal} = require('./chlocal');
  const cl = platform !== 'win32' || o.home != null ? chLocal({home: o.home != null ? path.resolve(o.home) : null, platform}) : null;
  // (on Windows the clean-up names the walk's folders: none without the home and the key folder)
  const cleanup = cl != null && (platform !== 'win32' || keysDir != null) ? cleanupOf({platform, home: cl.home, keysDir, bundle, walkDir}) : null;
  const end = () => { if (cleanup != null) plain('cleanup', {command: cleanup}); plain('failed'); };
  if (o.problem != null) { plain(o.problem); end(); return 2; }
  if (onInterrupt != null) {
    onInterrupt(async () => {
      plain('interrupted');
      await cl.stopAll().catch(() => {});
      end();
    });
  }
  try {
    return await walkFn(o, {texts, print, cl, bundle, keysDir, walkDir, cleanup});
  } catch (e) {
    plain('stopped', {why: e.message});
    end();
    return 1;
  }
}

async function walk(o, {texts, print, cl, bundle, keysDir, walkDir, cleanup, mods = null, user = {}}) {
  const m = mods != null ? mods : {makeGuard: require('./guard').makeGuard, wire: require('./wire').wire, raise: require('./raise').raise,
    runBlock: require('./drive').runBlock, openClient: require('./client').openClient};
  const fixtureDir = path.join(bundle, 'fixture');
  const runId = o.runId != null ? o.runId : defaultRunId(new Date());
  const key = (k) => path.join(keysDir, KEY_FILES[k]);
  const other = checkUser(user);
  const bad = other == null ? checkKeys(keysDir, {platform: user.platform}) : null;
  // (the guard reads the key files: only once they are as the walk expects them)
  const guard = other == null && bad == null ? m.makeGuard([key('linear'), key('sentry'), key('dsn')]) : {check: (t) => t};
  let hidden = [];
  let wired = null;
  const mask = maskOf(() => hidden, texts.hidden);
  const say = sayer({texts, guard, print, mask, raw: RAW});
  const config = () => ({
    home: cl.home, record: path.join(walkDir, 'record.json'), sendLog: path.join(walkDir, 'sends.md'), session: 'walk',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, fixtureDir, markerPrefix: markerPrefixOf(fixtureDir), settings: {},
    sentry: {keyFile: key('sentry'), dsns: {b: key('dsn')}},
    linear: {team: o.team, readKeyFile: key('linear'), teamKeyFile: key('linear')},
  });
  return runWalk({rc: o.rc, keysDir, team: o.team, runId, cleanup}, {
    say,
    text: (slot) => texts[slot],
    checkUser: () => other,
    checkKeys: () => bad,
    homeFresh: () => homeFresh(cl.home),
    wire: async () => {
      fs.mkdirSync(walkDir, {recursive: true, mode: 0o700});
      const w = await m.wire(config(), {open: m.openClient, start: () => cl.start(), stop: (rt) => cl.stop(rt), raiseFn: m.raise, now: Date.now,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms))});
      hidden = w.private || [];
      wired = w;
      return w;
    },
    install: (rc) => cl.install(rc),
    addCredential: (module, k) => cl.addCredential(module, key(k)),
    setSetting: (module, name, value) => cl.setSetting(module, name, value, mask),
    block: (deps, block, seen) => m.runBlock(block, {...deps, seen}),
    tags: (issues) => {
      // (a refused check, or one naming no masked kind, stops the walk: the line would name nothing to look for)
      const r = wired.deps.secrets(walkBlock(runId).rows[0]);
      if (r.refused != null) throw new Error(r.refused);
      if (!Array.isArray(r.tags) || r.tags.length === 0) throw new Error('the raised entries show no masked kind');
      // (Sentry's title is cut, so a tag past the cut is in no issue: the line names those the issues show)
      const shown = r.tags.filter((t) => issues.some((i) => `${i.title}\n${i.description}`.includes(t)));
      if (shown.length === 0) throw new Error('the new issues show no masked kind');
      return shown.join(', ');
    },
    sendLines: () => { try { return fs.readFileSync(path.join(walkDir, 'sends.md'), 'utf8').trim().split('\n'); } catch { return []; } },
  });
}

// the first interrupt stops the walk and then ends it; one more while it stops does nothing, so its last lines are said
function interrupts(on, exit) {
  return (stop) => {
    let stopping = false;
    on(() => { if (!stopping) { stopping = true; stop().finally(exit); } });
  };
}

if (require.main === module) {
  main(process.argv.slice(2), {onInterrupt: interrupts((f) => process.on('SIGINT', f), () => process.exit(130))})
    .then((code) => { process.exitCode = code; });
}

module.exports = {parseArgs, checkUser, checkKeys, homeFresh, defaultRunId, cleanupOf, markerPrefixOf, sayer, maskOf, interrupts, KEY_FILES, main, walk};
