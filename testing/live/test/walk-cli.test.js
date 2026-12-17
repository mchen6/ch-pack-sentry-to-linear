'use strict';
// The walk's command line: its options, the key files as the walk's first step leaves them, a new home, the run id,
// the marker from the fixture app, the clean-up command, and every line said through the guard.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {parseArgs, checkKeys, checkUser, homeFresh, defaultRunId, cleanupOf, markerPrefixOf, sayer, maskOf, interrupts, main, walk, KEY_FILES} = require('../walk-cli');
const TEXTS = require('../walk-texts.json');

const made = [];
const tmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; };
test.after(() => { for (const d of made) fs.rmSync(d, {recursive: true, force: true}); });

const KEY = ['fake', 'walk', 'sentry', 'key', '0002'].join('-');
function keysDir(mode = 0o600) {
  const dir = tmp('ch-p2-walk-keys-');
  for (const f of Object.values(KEY_FILES)) fs.writeFileSync(path.join(dir, f), `${KEY}-${f}\n`, {mode});
  return dir;
}

test('the options: the release candidate, the key folder and the team are needed; the home on Windows only, where it is needed; the run id is not', () => {
  assert.deepStrictEqual(parseArgs(['--rc', '1.1.0', '--keys', '/k', '--team', 'EXA'], 'linux'), {rc: '1.1.0', keysDir: '/k', team: 'EXA', home: null, runId: null});
  assert.deepStrictEqual(parseArgs(['--rc', '1.1.0', '--keys', 'C:\\k', '--team', 'EXA', '--home', 'C:\\walk', '--run-id', 'walk-0105'], 'win32'),
    {rc: '1.1.0', keysDir: 'C:\\k', team: 'EXA', home: 'C:\\walk', runId: 'walk-0105'});
  assert.deepStrictEqual(parseArgs(['--rc', '1.1.0', '--keys', '/k'], 'linux'), {problem: 'usage'});
  assert.deepStrictEqual(parseArgs(['--rc', 'latest', '--keys', '/k', '--team', 'EXA'], 'linux'), {problem: 'rcNotVersion'});
  assert.deepStrictEqual(parseArgs(['--rc', '1.1.0', '--keys', 'C:\\k', '--team', 'EXA'], 'win32'), {problem: 'homeNeeded'});
  assert.deepStrictEqual(parseArgs(['--rc', '1.1.0', '--keys', '/k', '--team', 'EXA', '--home', '/h'], 'linux'), {problem: 'homeWindowsOnly'});
});

test('off Windows the walk runs as its own user only, in that user\'s own home', () => {
  assert.strictEqual(checkUser({platform: 'linux', user: 'chwalk', home: '/home/chwalk', userHome: '/home/chwalk'}), null);
  assert.deepStrictEqual(checkUser({platform: 'linux', user: 'someone', home: '/home/someone', userHome: '/home/someone'}), {slot: 'notWalkUser', vars: {user: 'someone', walkUser: 'chwalk'}});
  assert.deepStrictEqual(checkUser({platform: 'darwin', user: 'chwalk', home: '/Users/someone', userHome: '/Users/chwalk'}), {slot: 'notWalkHome', vars: {home: '/Users/someone', walkUser: 'chwalk'}});
  assert.strictEqual(checkUser({platform: 'win32', user: 'someone', home: 'C:\\Users\\someone', userHome: 'C:\\Users\\someone'}), null);
});

test('the key files: each there, a plain file, yours, readable by you and by you only; a refusal names the file by what it holds, never its text', {skip: process.platform === 'win32' && 'owner, mode and links are checked on POSIX'}, () => {
  assert.strictEqual(checkKeys(keysDir(), {platform: 'linux'}), null);
  const open = keysDir(0o644);
  assert.deepStrictEqual(checkKeys(open, {platform: 'linux'}), {code: 'open', file: 'linear'});
  assert.deepStrictEqual(checkKeys(keysDir(0o200), {platform: 'linux'}), {code: 'unreadable', file: 'linear'});
  const missing = keysDir();
  fs.rmSync(path.join(missing, KEY_FILES.dsn));
  assert.deepStrictEqual(checkKeys(missing, {platform: 'linux'}), {code: 'missing', file: 'dsn'});
  const linked = keysDir();
  fs.rmSync(path.join(linked, KEY_FILES.sentry));
  fs.symlinkSync(path.join(linked, KEY_FILES.linear), path.join(linked, KEY_FILES.sentry));
  assert.deepStrictEqual(checkKeys(linked, {platform: 'linux'}), {code: 'notPlain', file: 'sentry'});
  assert.deepStrictEqual(checkKeys(keysDir(), {platform: 'linux', uid: process.getuid() + 1}), {code: 'notYours', file: 'linear'});
});

test('on Windows the key files need only be there, each a plain file', () => {
  const missing = keysDir();
  fs.rmSync(path.join(missing, KEY_FILES.linear));
  assert.deepStrictEqual(checkKeys(missing, {platform: 'win32', uid: null}), {code: 'missing', file: 'linear'});
  assert.strictEqual(checkKeys(keysDir(0o644), {platform: 'win32', uid: null}), null);
});

test('a new home is one not there yet, or an empty folder', () => {
  const base = tmp('ch-p2-walk-home-');
  assert.strictEqual(homeFresh(path.join(base, 'none')), true);
  assert.strictEqual(homeFresh(base), true);
  fs.writeFileSync(path.join(base, 'installed.json'), '{}');
  assert.strictEqual(homeFresh(base), false);
});

test('the run id is walk- and the month and day where the walk runs, unless one is given', () => {
  assert.strictEqual(defaultRunId(new Date(2026, 11, 31, 9, 0)), 'walk-1231');
  assert.strictEqual(defaultRunId(new Date(2027, 0, 5, 23, 59)), 'walk-0105');
});

test('the clean-up: the walk user removed, or on Windows the walk\'s folders removed', () => {
  assert.strictEqual(cleanupOf({platform: 'linux'}), 'sudo userdel -r chwalk');
  assert.strictEqual(cleanupOf({home: 'C:\\walk\\home', platform: 'win32', keysDir: 'C:\\walk\\keys', bundle: 'C:\\walk\\bundle', walkDir: 'C:\\walk\\run'}),
    'Remove-Item -Recurse -Force \'C:\\walk\\home\', \'C:\\walk\\run\', \'C:\\walk\\keys\', \'C:\\walk\\bundle\'');
});

test('the marker prefix is the fixture app\'s own: the marker its sets put in a title, less the run id', () => {
  const fixture = (body) => {
    const dir = tmp('ch-p2-walk-fixture-');
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.writeFileSync(path.join(dir, 'lib', 'sets.js'), body);
    return dir;
  };
  assert.strictEqual(markerPrefixOf(fixture("module.exports = {setOf: (n, run) => [{spec: {marker: 'mk-' + run}}]};")), 'mk-');
  assert.throws(() => markerPrefixOf(fixture("module.exports = {setOf: (n, run) => [{spec: {marker: 'other'}}]};")), /the fixture app's marker does not end in the run id/);
});

test('each line is said from its slot through the guard: a line holding a key is not printed, and says so', () => {
  const printed = [];
  const guard = {check: (t) => { if (t.includes(KEY)) throw new Error('refused: the output would hold a key; nothing was written'); return t; }};
  const say = sayer({texts: {stopped: 'Stopped: {why}.', begin: 'Walk {runId}: starting.'}, guard, print: (t) => printed.push(t)});
  assert.strictEqual(say('begin', {runId: 'walk-1231'}), true);
  assert.strictEqual(say('stopped', {why: `the key ${KEY} leaked`}), false);
  const masked = [];
  const sayM = sayer({texts: {check: 'test {row}: {failures}', openLink: 'Open {url}', cleanup: 'Run: {command}'}, guard, print: (t) => masked.push(t),
    mask: (t) => t.replaceAll('test', '<hidden>'), raw: ['url', 'command']});
  sayM('check', {row: 'K1', failures: 'the test issue'});
  sayM('openLink', {url: 'https://linear.app/test/issue/EXA-1'});
  sayM('cleanup', {command: 'Remove-Item \'C:\\test\''});
  assert.deepStrictEqual(masked, ['test K1: the <hidden> issue', 'Open https://linear.app/test/issue/EXA-1', 'Run: Remove-Item \'C:\\test\'']);
  assert.deepStrictEqual(printed, ['Walk walk-1231: starting.', 'refused: the output would hold a key; nothing was written']);
  assert.throws(() => say('nope'), /no slot nope/);
});

test('what ch-local prints while a setting is set shows each value kept from the output as the placeholder slot\'s text', () => {
  const mask = maskOf(() => ['org-example', 'web-example'], '<hidden>');
  assert.strictEqual(mask('ch-access-sentry.sentryOrg: (none) -> "org-example"; web-example too\n'), 'ch-access-sentry.sentryOrg: (none) -> "<hidden>"; <hidden> too\n');
  assert.strictEqual(mask('a.b c (none) -> 1'), 'a.b c (none) -> 1');
});

test('a Sentry short id shows its project as the placeholder too: it holds the project\'s name in capitals', () => {
  const mask = maskOf(() => ['web', 'acme-web', 'acme.example'], '<hidden>');
  assert.strictEqual(mask('Without one: ACME-WEB-12 (its line), ACME-WEB-13 (its line).'), 'Without one: <hidden>-12 (its line), <hidden>-13 (its line).');
  assert.strictEqual(mask('acmexexample'), 'acmexexample');
});

test('an interrupt says so at once, then the clean-up and the last line; one more while the walk stops does nothing', async () => {
  const printed = [];
  let interrupt = null;
  main(['--rc', '1.1.0', '--keys', '/k', '--team', 'EXA'], {print: (t) => printed.push(t), platform: 'linux', walkFn: () => new Promise(() => {}), onInterrupt: (stop) => { interrupt = stop; }});
  const stopped = interrupt();
  assert.deepStrictEqual(printed, [TEXTS.interrupted]);
  await stopped;
  assert.deepStrictEqual(printed, [TEXTS.interrupted, TEXTS.cleanup.replace('{command}', 'sudo userdel -r chwalk'), TEXTS.failed]);
  let signal = null;
  let finish = null;
  const did = [];
  interrupts((f) => { signal = f; }, () => did.push('exit'))(() => { did.push('stop'); return new Promise((resolve) => { finish = resolve; }); });
  signal();
  signal();
  assert.deepStrictEqual(did, ['stop']);
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(did, ['stop', 'exit']);
});

test('an option that is wrong says so, then the clean-up and that the walk failed; a throw before the walk\'s steps ends the same way', async () => {
  const printed = [];
  const print = (t) => printed.push(t);
  assert.strictEqual(await main(['--rc', 'latest', '--keys', '/k', '--team', 'EXA'], {print, platform: 'linux'}), 2);
  assert.deepStrictEqual(printed, [TEXTS.rcNotVersion, TEXTS.cleanup.replace('{command}', 'sudo userdel -r chwalk'), TEXTS.failed]);
  printed.length = 0;
  assert.strictEqual(await main(['--rc', '1.1.0', '--keys', 'C:\\k', '--team', 'EXA'], {print, platform: 'win32'}), 2);
  assert.deepStrictEqual(printed, [TEXTS.homeNeeded, TEXTS.failed]);
  printed.length = 0;
  assert.strictEqual(await main(['--rc', '1.1.0', '--keys', '/k', '--team', 'EXA'], {print, platform: 'linux', walkFn: async () => { throw new Error('a part could not be loaded'); }}), 1);
  assert.deepStrictEqual(printed, [TEXTS.stopped.replace('{why}', 'a part could not be loaded'), TEXTS.cleanup.replace('{command}', 'sudo userdel -r chwalk'), TEXTS.failed]);
});

test('wired, the walk hides the Sentry org and projects in the values it says and in what ch-local prints while a setting is set, and shows the link as it is', async () => {
  const keys = keysDir();
  const bundle = tmp('ch-p2-walk-bundle-');
  fs.mkdirSync(path.join(bundle, 'fixture', 'lib'), {recursive: true});
  fs.writeFileSync(path.join(bundle, 'fixture', 'lib', 'sets.js'), "module.exports = {setOf: (n, run) => [{spec: {marker: 'mk-' + run}}]};");
  const masks = [];
  const cl = {
    home: path.join(bundle, 'home'),
    install: async () => ({ok: true}),
    addCredential: async () => ({ok: true}),
    setSetting: async (m, n, v, mask) => { masks.push(mask); return {ok: true}; },
    start: async () => ({}),
    stop: async () => {},
  };
  const url = 'https://linear.app/org-example/issue/EXA-8';
  const mods = {
    makeGuard: require('../guard').makeGuard,
    wire: async (config) => {
      assert.strictEqual(config.markerPrefix, 'mk-');
      return {org: 'org-example', deps: {}, close: async () => {}, private: ['org-example', 'web-example']};
    },
    raise: null,
    openClient: null,
    runBlock: async (block, deps) => {
      deps.seen('K2', {writtenEarlier: [{url}]});
      return {rows: [{row: 'K1', pass: false, failures: ['no issue of web-example']}, {row: 'K2', pass: true, failures: []}]};
    },
  };
  const printed = [];
  const code = await walk({rc: '1.1.0', team: 'EXA', runId: 'walk-1231'}, {texts: TEXTS, print: (t) => printed.push(t), cl, bundle, keysDir: keys,
    walkDir: path.join(bundle, 'walk-run'), cleanup: 'sudo userdel -r chwalk', mods, user: {platform: process.platform === 'win32' ? 'win32' : 'linux', user: 'chwalk', home: '/home/chwalk', userHome: '/home/chwalk'}});
  assert.strictEqual(code, 1);
  assert.ok(printed.includes(TEXTS.check.replace('{row}', 'K1').replace('{result}', 'FAIL').replace('{failures}', `no issue of ${TEXTS.hidden}`)), printed.join('\n'));
  // (one setting, the Linear team, as ch-local's README: what ch-local prints while it is set is masked too)
  assert.strictEqual(masks.length, 1);
  assert.strictEqual(masks[0]('in org-example: -> "EXA"'), `in ${TEXTS.hidden}: -> "EXA"`);
  assert.deepStrictEqual(printed.slice(-2), [TEXTS.cleanup.replace('{command}', 'sudo userdel -r chwalk'), TEXTS.failed]);
  assert.ok(!printed.some((t) => t.includes(KEY)));
});

test('on a system other than Linux or Windows the walk refuses at the start, before anything is read, and names no command', async () => {
  const printed = [];
  let walked = false;
  assert.strictEqual(await main(['--rc', '1.1.0', '--keys', '/k', '--team', 'EXA'], {print: (t) => printed.push(t), platform: 'darwin', walkFn: async () => { walked = true; return 0; }}), 1);
  assert.deepStrictEqual(printed, [TEXTS.notOnThisSystem, TEXTS.failed]);
  assert.strictEqual(walked, false);
});

const SHOWN = [{title: 'web: see <awsKey>', description: 'no tag here'}, {title: 'web: none', description: 'see <githubToken>'}];
async function wiredWalk(answer, issues = SHOWN) {
  const keys = keysDir();
  const bundle = tmp('ch-p2-walk-bundle-');
  fs.mkdirSync(path.join(bundle, 'fixture', 'lib'), {recursive: true});
  fs.writeFileSync(path.join(bundle, 'fixture', 'lib', 'sets.js'), "module.exports = {setOf: (n, run) => [{spec: {marker: 'mk-' + run}}]};");
  const asked = [];
  const ok = async () => ({ok: true});
  const cl = {home: path.join(bundle, 'home'), install: ok, addCredential: ok, setSetting: ok, start: async () => ({}), stop: async () => {}};
  const mods = {
    makeGuard: require('../guard').makeGuard,
    wire: async () => ({org: 'org-example', close: async () => {}, private: ['org-example'],
      deps: {secrets: (row) => { asked.push([row.row, row.runId, row.raise]); return answer; }}}),
    runBlock: async (block, deps) => {
      deps.seen('K1', {}, issues);
      deps.seen('K2', {writtenEarlier: [{url: 'https://linear.app/ws-example/issue/EXA-8'}]}, []);
      return {rows: [{row: 'K0', pass: true, failures: []}, {row: 'K1', pass: true, failures: []}, {row: 'K2', pass: true, failures: []}]};
    },
  };
  const printed = [];
  const code = await walk({rc: '1.1.0', team: 'EXA', runId: 'walk-1231'}, {texts: TEXTS, print: (t) => printed.push(t), cl, bundle, keysDir: keys,
    walkDir: path.join(bundle, 'walk-run'), cleanup: 'sudo userdel -r chwalk', mods, user: {platform: process.platform === 'win32' ? 'win32' : 'linux', user: 'chwalk', home: '/home/chwalk', userHome: '/home/chwalk'}});
  return {code, printed, asked};
}

test('wired, the look-in-Linear line names the raised entries\' tags that the new issues show, in a title or in a description; one in neither, past the cut, is left out', async () => {
  const {code, printed, asked} = await wiredWalk({secrets: ['x'], tags: ['<awsKey>', '<jwt>', '<githubToken>']});
  assert.strictEqual(code, 0, printed.join('\n'));
  assert.ok(printed.includes(TEXTS.lookInLinear.replace('{tags}', '<awsKey>, <githubToken>')), printed.join('\n'));
  // (the raised entries' secrets: K0's raise, the one the walk makes)
  assert.deepStrictEqual(asked, [['K0', 'walk-1231', {set: 'e9', only: [5, 12], project: 'b'}]]);
});

test('wired, a check of the first row that is refused or names no masked kind stops the walk with its reason, and no look-in-Linear line is said', async () => {
  for (const [answer, why, issues] of [[{refused: 'the walk\'s set raises no entry'}, 'the walk\'s set raises no entry'], [{secrets: ['x'], tags: []}, 'the raised entries show no masked kind'],
    [{secrets: ['x'], tags: ['<awsKey>']}, 'the new issues show no masked kind', [{title: 'web: see', description: null}]]]) {
    const {code, printed} = await wiredWalk(answer, issues);
    assert.strictEqual(code, 1, printed.join('\n'));
    assert.ok(printed.includes(TEXTS.stopped.replace('{why}', why)), printed.join('\n'));
    assert.ok(!printed.some((l) => l.startsWith(TEXTS.lookInLinear.split('{tags}')[0])), printed.join('\n'));
  }
});

test('the last line of a walk that failed is the same whatever failed: a refusal, a stop, a row, the key files, an option or an interrupt', async () => {
  const LAST = 'Walk failed. Send this whole output back, and don\'t run the walk again until you hear from us.';
  const FAILED = {
    refusal: {runBlock: async () => ({rows: [], refused: 'Sentry already lists 2 errors from the last 24 hours in the walk\'s project'})},
    stop: {runBlock: async () => ({rows: [], stopped: 'K1: Sentry listed 1 of the 2 raised issues in the time the driver waits'})},
    row: {runBlock: async () => ({rows: [{row: 'K1', pass: false, failures: ['Linear shows 1 new issue for the 2 errors raised.']}]})},
    throw: {runBlock: async () => { throw new Error('no answer'); }},
    keys: {keys: (dir) => fs.rmSync(path.join(dir, KEY_FILES.dsn))},
    'not the walk\'s user': {user: 'someone'},
  };
  for (const [what, f] of Object.entries(FAILED)) {
    const keys = keysDir();
    if (f.keys != null) f.keys(keys);
    const bundle = tmp('ch-p2-walk-bundle-');
    fs.mkdirSync(path.join(bundle, 'fixture', 'lib'), {recursive: true});
    fs.writeFileSync(path.join(bundle, 'fixture', 'lib', 'sets.js'), "module.exports = {setOf: (n, run) => [{spec: {marker: 'mk-' + run}}]};");
    const ok = async () => ({ok: true});
    const cl = {home: path.join(bundle, 'home'), install: ok, addCredential: ok, setSetting: ok, start: async () => ({}), stop: async () => {}};
    const mods = {makeGuard: require('../guard').makeGuard, wire: async () => ({org: 'org-example', close: async () => {}, private: [], deps: {}}), runBlock: f.runBlock};
    const printed = [];
    const code = await walk({rc: '1.1.0', team: 'EXA', runId: 'walk-1231'}, {texts: TEXTS, print: (t) => printed.push(t), cl, bundle, keysDir: keys,
      walkDir: path.join(bundle, 'walk-run'), cleanup: 'sudo userdel -r chwalk', mods, user: {platform: 'linux', user: f.user || 'chwalk', home: '/home/chwalk', userHome: '/home/chwalk'}});
    assert.deepStrictEqual([what, code, printed.at(-1)], [what, 1, LAST]);
  }
  const printed = [];
  const print = (t) => printed.push(t);
  let interrupt = null;
  await main(['--rc', '1.1.0', '--keys', '/k', '--team', 'EXA'], {print, platform: 'linux', walkFn: async () => 0, onInterrupt: (stop) => { interrupt = stop; }});
  await interrupt();
  assert.deepStrictEqual([printed.includes(TEXTS.interrupted), printed.at(-1)], [true, LAST]);
  for (const [argv, platform] of [[['--rc', 'latest', '--keys', '/k', '--team', 'EXA'], 'linux'], [[], 'linux'], [['--rc', '1.1.0', '--keys', '/k', '--team', 'EXA'], 'darwin']]) {
    printed.length = 0;
    assert.notStrictEqual(await main(argv, {print, platform}), 0);
    assert.strictEqual(printed.at(-1), LAST);
  }
});

test('the running line names the walk\'s three runs, as cleared', () => {
  assert.strictEqual(TEXTS.running, 'Raising the two test errors in Sentry, then running the pack three times: a look that writes nothing, a run that files the two errors by name, and the same run again naming none.');
});
