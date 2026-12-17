'use strict';
// The walk's one command, on fakes: its steps in order, each said by a named slot of the texts file; a refusal or a
// failed step ends it; the clean-up line is said last on every path.
const test = require('node:test');
const assert = require('node:assert');
const {runWalk, walkBlock, SLOTS} = require('../walk-run');
const TEXTS = require('../walk-texts.json');

const URL1 = 'https://linear.app/ws-example/issue/EXA-7';

function fakes(over = {}) {
  const said = [];
  const calls = [];
  const io = {
    say: (slot, vars = {}) => { said.push([slot, vars]); return true; },
    text: (slot) => `<${slot}>`,
    checkUser: () => null,
    checkKeys: () => null,
    homeFresh: () => true,
    wire: async () => { calls.push('wire'); return {org: 'org-example', deps: {fake: true}, close: async () => calls.push('close')}; },
    install: async (rc) => { calls.push(`install ${rc}`); return {ok: true}; },
    addCredential: async (m) => { calls.push(`credential ${m}`); return {ok: true}; },
    setSetting: async (m, k, v) => { calls.push(`setting ${m}.${k}=${v}`); return {ok: true}; },
    block: async (deps, block, seen) => {
      calls.push(`block ${block.rows.map((r) => r.row).join(',')}`);
      seen('K1', {}, ISSUES);
      seen('K2', {writtenEarlier: [{kind: 'create', identifier: 'EXA-7', url: null}, {kind: 'create', identifier: 'EXA-8', url: URL1}]});
      return {rows: [{row: 'K0', pass: true, failures: []}, {row: 'K1', pass: true, failures: []}, {row: 'K2', pass: true, failures: []}]};
    },
    sendLines: () => ['| line 1 |', '| line 2 |'],
    tags: (issues) => { calls.push(['tags', issues]); return '<awsKey>, <githubToken>'; },
    ...over,
  };
  return {io, said, calls, slots: () => said.map(([s]) => s)};
}
const ISSUES = [{title: 'one <awsKey>', description: 'd'}, {title: 'two', description: '<githubToken>'}];
const opts = {rc: '1.1.0', keysDir: '/home/chwalk/walk-keys', team: 'EXA', runId: 'walk-1231', cleanup: 'sudo userdel -r chwalk'};

test('the walk follows ch-local\'s README: installs, stores the two keys, sets the Linear team only, runs its three rows and says what to look at, in that order', async () => {
  const f = fakes();
  assert.strictEqual(await runWalk(opts, f.io), 0);
  // (no sentryOrg: the README sets it only for a key that sees more than one organization, and the walk's sees one)
  assert.deepStrictEqual(f.calls, ['wire', 'install 1.1.0', 'credential ch-access-sentry', 'credential ch-access-linear',
    'setting ch-access-linear.linearTeam=EXA', 'block K0,K1,K2', ['tags', ISSUES], 'close']);
  assert.deepStrictEqual(f.slots(), ['begin', 'installing', 'credentials', 'settings', 'running', 'check', 'check', 'check',
    'lookInLinear', 'openLink', 'sendLines', 'cleanup', 'passed']);
  assert.deepStrictEqual(f.said.find(([s]) => s === 'openLink')[1], {url: URL1});
  assert.deepStrictEqual(f.said.find(([s]) => s === 'lookInLinear')[1], {tags: '<awsKey>, <githubToken>'});
  assert.deepStrictEqual(f.said.at(-2), ['cleanup', {command: 'sudo userdel -r chwalk'}]);
});

test('the walk\'s block: the approved set raised and looked at, the two errors filed by name after a passing look, and the run again with no file', () => {
  const raise = {set: 'e9', only: [5, 12], project: 'b'};
  assert.deepStrictEqual(walkBlock('walk-1231'), {id: 'walk-walk-1231', walk: true, rows: [
    {row: 'K0', runId: 'walk-1231', project: 'b', raise, look: true, newIssues: 2, creates: 0, gateCreates: 2, comments: 0},
    {row: 'K1', again: true, runId: 'walk-1231', project: 'b', raise, fileFrom: 'K0', afterPass: true, newIssues: 2, creates: 2, comments: 0},
    {row: 'K2', again: true, runId: 'walk-1231', project: 'b', newIssues: 0, creates: 0, comments: 0}]});
});

test('run as another user than the walk\'s, or with another home, the walk stops before anything is read or installed, and the clean-up is said', async () => {
  for (const other of [{slot: 'notWalkUser', vars: {user: 'someone', walkUser: 'chwalk'}}, {slot: 'notWalkHome', vars: {home: '/home/someone', walkUser: 'chwalk'}}]) {
    const f = fakes({checkUser: () => other});
    assert.strictEqual(await runWalk(opts, f.io), 1);
    assert.deepStrictEqual(f.calls, []);
    assert.deepStrictEqual(f.said, [['begin', {runId: 'walk-1231'}], [other.slot, other.vars], ['cleanup', {command: 'sudo userdel -r chwalk'}], ['failed', {}]]);
  }
});

test('key files not as the walk\'s first step leaves them stop the walk before anything is read or installed, each refusal its own slot naming the file', async () => {
  for (const [code, slot] of [['missing', 'keyMissing'], ['notPlain', 'keyNotPlain'], ['notYours', 'keyNotYours'], ['open', 'keyOpen'], ['unreadable', 'keyUnreadable']]) {
    const f = fakes({checkKeys: () => ({code, file: 'dsn'})});
    assert.strictEqual(await runWalk(opts, f.io), 1);
    assert.deepStrictEqual(f.calls, []);
    assert.deepStrictEqual(f.said, [['begin', {runId: 'walk-1231'}], [slot, {file: '<fileDsn>'}], ['cleanup', {command: 'sudo userdel -r chwalk'}], ['failed', {}]]);
  }
});

test('a home that is not new stops the walk before anything is installed', async () => {
  const f = fakes({homeFresh: () => false});
  assert.strictEqual(await runWalk(opts, f.io), 1);
  assert.deepStrictEqual(f.calls, []);
  assert.deepStrictEqual(f.slots(), ['begin', 'homeNotFresh', 'cleanup', 'failed']);
});

test('a step that fails or throws ends the walk with its reason, and the clean-up is still said', async () => {
  const failed = fakes({install: async () => ({ok: false, why: 'npx exited 1'})});
  assert.strictEqual(await runWalk(opts, failed.io), 1);
  assert.deepStrictEqual(failed.slots(), ['begin', 'installing', 'stopped', 'cleanup', 'failed']);
  assert.deepStrictEqual(failed.said[2][1], {why: 'npx exited 1'});
  assert.ok(failed.calls.includes('close'));

  const threw = fakes({setSetting: async () => { throw new Error('the settings command exited 1'); }});
  assert.strictEqual(await runWalk(opts, threw.io), 1);
  assert.deepStrictEqual(threw.slots(), ['begin', 'installing', 'credentials', 'settings', 'stopped', 'cleanup', 'failed']);
  assert.ok(threw.calls.includes('close'));

  const unwired = fakes({wire: async () => { throw new Error('the Sentry key sees 2 orgs; the driver needs exactly one'); }});
  assert.strictEqual(await runWalk(opts, unwired.io), 1);
  assert.deepStrictEqual(unwired.slots(), ['begin', 'stopped', 'cleanup', 'failed']);
});

test('a refused block names why, says the clean-up and ends with the failure; a row that fails says its failures and the walk fails', async () => {
  const refused = fakes({block: async () => ({rows: [], refused: 'the walk: 1 issue of the walk\'s project in the window has an open Linear issue holding its link'})});
  assert.strictEqual(await runWalk(opts, refused.io), 1);
  assert.deepStrictEqual(refused.slots(), ['begin', 'installing', 'credentials', 'settings', 'running', 'refused', 'sendLines', 'cleanup', 'failed']);

  const red = fakes({block: async () => ({rows: [{row: 'K1', pass: false, failures: ['no new issue shows a masked value']}], stopped: 'K2: the tool answered an error'})});
  assert.strictEqual(await runWalk(opts, red.io), 1);
  assert.deepStrictEqual(red.slots(), ['begin', 'installing', 'credentials', 'settings', 'running', 'check', 'stopped', 'sendLines', 'cleanup', 'failed']);
  assert.deepStrictEqual(red.said[5][1], {row: 'K1', result: 'FAIL', failures: 'no new issue shows a masked value'});
});

test('with no earlier write to open, the walk says no link and fails', async () => {
  const f = fakes({block: async () => ({rows: [{row: 'K0', pass: true, failures: []}, {row: 'K1', pass: true, failures: []}, {row: 'K2', pass: true, failures: []}]})});
  assert.strictEqual(await runWalk(opts, f.io), 1);
  assert.ok(f.slots().includes('noLink'));
  assert.ok(!f.slots().includes('openLink'));
});

test('a line the guard keeps from the screen fails the walk, even with every check passed', async () => {
  const f = fakes();
  const say = f.io.say;
  f.io.say = (slot, vars) => { say(slot, vars); return slot !== 'openLink'; };
  assert.strictEqual(await runWalk(opts, f.io), 1);
  assert.deepStrictEqual(f.slots().slice(-2), ['cleanup', 'failed']);
});

test('every slot the walk says is in the texts file, each filled only with the values the walk gives it', () => {
  assert.deepStrictEqual(Object.keys(TEXTS).sort(), Object.keys(SLOTS).sort());
  for (const [slot, vars] of Object.entries(SLOTS)) {
    assert.strictEqual(typeof TEXTS[slot], 'string');
    const used = [...TEXTS[slot].matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]);
    for (const v of used) assert.ok(vars.includes(v), `${slot} uses {${v}}, which the walk doesn't give it`);
  }
});

test('a stop while the tags are found still says the send-log lines, before the clean-up and the failure, and names nothing to look at', async () => {
  const f = fakes({tags: () => { throw new Error('the new issues show no masked kind'); }});
  assert.strictEqual(await runWalk(opts, f.io), 1);
  assert.deepStrictEqual(f.slots(), ['begin', 'installing', 'credentials', 'settings', 'running', 'check', 'check', 'check', 'sendLines', 'stopped', 'cleanup', 'failed']);
  assert.deepStrictEqual(f.said.find(([x]) => x === 'stopped')[1], {why: 'the new issues show no masked kind'});
});
