'use strict';
// The walk's ch-local steps, on a fake spawn: the commands a user runs, each key piped from its file and never in
// what a step says, each setting asked at the user's own terminal, the home the user's default or the one named.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const {chLocal, homeOf} = require('../chlocal');

const KEY = ['fake', 'walk', 'linear', 'key', '0001'].join('-');
const HOME = '/home/chwalk/.countinghouse';

function fake({status = () => 0} = {}) {
  const runs = [];
  const files = {
    [path.join(HOME, 'modules.json')]: JSON.stringify({modules: {'@countinghouse/ch-access-linear': {version: '0.3.1'}}}),
    [path.join(HOME, 'module-store', '@countinghouse', 'ch-access-linear', '0.3.1', 'package.json')]: JSON.stringify({countinghouse: {remotes: [{url: 'https://docs.acme-example.invalid/mcp'}, {url: 'https://mcp.acme-example.invalid/mcp', credential: {env: 'EXAMPLE_KEY'}}]}}),
    '/home/chwalk/walk-keys/linear-team': `${KEY}\n`,
  };
  const spawnSync = (cmd, args, o) => { runs.push({cmd, args, o}); return {status: status(runs.length), stdout: `said ${KEY}`, stderr: ''}; };
  const readFile = (f) => { if (!(f in files)) throw Object.assign(new Error('no file'), {code: 'ENOENT'}); return files[f]; };
  const cl = chLocal({env: {PATH: '/usr/bin'}, platform: 'linux', homedir: () => '/home/chwalk', spawnSync, readFile, node: '/usr/bin/node', npx: 'npx'});
  return {cl, runs};
}

test('install: npx at the release candidate with pack 1, then the home\'s own install adds pack 2, their output kept from the screen', async () => {
  const {cl, runs} = fake();
  assert.deepStrictEqual(await cl.install('1.1.0'), {ok: true});
  assert.deepStrictEqual(runs.map((r) => [r.cmd, ...r.args]), [
    ['npx', '--yes', '@countinghouse/ch-local@1.1.0', 'install', '--pack', 'ci-failure-triage'],
    ['/usr/bin/node', path.join(HOME, 'bin', 'ch-local.js'), 'install', '--pack', 'sentry-to-linear']]);
  assert.ok(runs.every((r) => r.o.stdio[1] === 'pipe' && r.o.stdio[2] === 'pipe'));
  assert.ok(runs.every((r) => r.o.env.COUNTINGHOUSE_HOME === undefined));
});

test('a failed install step says which and its exit, nothing of its output', async () => {
  const {cl} = fake({status: (n) => (n === 2 ? 3 : 0)});
  assert.deepStrictEqual(await cl.install('1.1.0'), {ok: false, why: 'adding sentry-to-linear exited 3'});
});

test('a key is piped from its file to credentials add, to the origin of the remote the installed module declares its key for, and is in nothing the step says', async () => {
  const {cl, runs} = fake();
  assert.deepStrictEqual(await cl.addCredential('ch-access-linear', '/home/chwalk/walk-keys/linear-team'), {ok: true});
  assert.deepStrictEqual(runs[0].args.slice(1), ['credentials', 'add', 'ch-access-linear', '--to', 'https://mcp.acme-example.invalid']);
  assert.strictEqual(runs[0].o.input, `${KEY}\n`);
  assert.ok(!runs[0].args.join(' ').includes(KEY));
  const failed = fake({status: () => 1});
  const r = await failed.cl.addCredential('ch-access-linear', '/home/chwalk/walk-keys/linear-team');
  assert.deepStrictEqual(r, {ok: false, why: 'storing ch-access-linear\'s key exited 1'});
});

// a child that prints its lines and exits with its status
function printingChild(lines, status) {
  const {EventEmitter} = require('node:events');
  const {PassThrough} = require('node:stream');
  const child = Object.assign(new EventEmitter(), {stdout: new PassThrough(), stderr: new PassThrough()});
  setImmediate(() => {
    for (const [stream, text] of lines) child[stream].write(text);
    child.stdout.end();
    child.stderr.end();
    setImmediate(() => child.emit('close', status, null));
  });
  return child;
}

test('a setting is set with the user\'s own terminal answering its question, what it prints passed through the mask and never timed out', async () => {
  const runs = [];
  const shown = {stdout: '', stderr: ''};
  const spawn = (cmd, args, o) => { runs.push({cmd, args, o}); return printingChild([['stderr', 'change sentryOrg to "org-example"? '], ['stdout', 'sentryOrg: -> "org-example"\n']], 0); };
  const cl = chLocal({env: {}, platform: 'linux', homedir: () => '/home/chwalk', spawn, node: '/usr/bin/node',
    out: {stdout: {write: (t) => { shown.stdout += t; }}, stderr: {write: (t) => { shown.stderr += t; }}}});
  const mask = (t) => t.replaceAll('org-example', '<hidden>');
  assert.deepStrictEqual(await cl.setSetting('ch-access-sentry', 'sentryOrg', 'org-example', mask), {ok: true});
  assert.deepStrictEqual(runs[0].args.slice(1), ['settings', 'set', 'ch-access-sentry.sentryOrg', 'org-example']);
  assert.deepStrictEqual(runs[0].o.stdio, ['inherit', 'pipe', 'pipe']);
  assert.strictEqual(runs[0].o.timeout, undefined);
  assert.deepStrictEqual(shown, {stderr: 'change sentryOrg to "<hidden>"? ', stdout: 'sentryOrg: -> "<hidden>"\n'});
  const no = chLocal({env: {}, platform: 'linux', homedir: () => '/home/chwalk', spawn: () => printingChild([], 1), node: 'node', out: {stdout: {write() {}}, stderr: {write() {}}}});
  assert.deepStrictEqual(await no.setSetting('ch-access-sentry', 'sentryOrg', 'org-example', mask), {ok: false, why: 'setting ch-access-sentry.sentryOrg exited 1'});
});

test('a key for a module the home doesn\'t hold is refused before anything runs', async () => {
  const {cl, runs} = fake();
  await assert.rejects(cl.addCredential('ch-access-sentry', '/home/chwalk/walk-keys/linear-team'), /the home holds no ch-access-sentry/);
  assert.strictEqual(runs.length, 0);
});

test('the home: the user\'s default, or COUNTINGHOUSE_HOME for every step when --home names one', async () => {
  assert.strictEqual(homeOf({home: null, env: {}, platform: 'linux', homedir: () => '/home/chwalk'}), HOME);
  assert.strictEqual(homeOf({home: null, env: {LOCALAPPDATA: 'C:\\Users\\m\\AppData\\Local'}, platform: 'win32', homedir: () => 'C:\\Users\\m'}), 'C:\\Users\\m\\AppData\\Local\\countinghouse');
  const runs = [];
  const cl = chLocal({home: '/home/m/walk-home', env: {}, platform: 'linux', spawnSync: (cmd, args, o) => { runs.push(o); return {status: 0}; }, node: 'node', npx: 'npx'});
  await cl.install('1.1.0');
  const set = chLocal({home: '/home/m/walk-home', env: {}, platform: 'linux', spawn: (cmd, args, o) => { runs.push(o); return printingChild([], 0); }, node: 'node', out: {stdout: {write() {}}, stderr: {write() {}}}});
  await set.setSetting('ch-access-linear', 'linearTeam', 'EXA', (t) => t);
  assert.ok(runs.length === 3 && runs.every((o) => o.env.COUNTINGHOUSE_HOME === '/home/m/walk-home'));
  assert.strictEqual(cl.home, '/home/m/walk-home');
});

// a server that says it is ready on standard error and answers each request on standard output
function fakeServer(answers) {
  const {EventEmitter} = require('node:events');
  const {PassThrough} = require('node:stream');
  const child = Object.assign(new EventEmitter(), {stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, exitCode: null, signalCode: null});
  const got = [];
  child.stdin.on('data', (d) => {
    for (const l of String(d).split('\n').filter(Boolean)) {
      const m = JSON.parse(l);
      got.push(m);
      child.stdout.write(JSON.stringify({jsonrpc: '2.0', id: m.id, result: answers[m.method]}) + '\n');
    }
  });
  setImmediate(() => child.stderr.write('countinghouse ready\n'));
  return {child, got};
}

test('the server is started as a client starts it, start --stdio in the home, and the run is its sentry_to_linear call', async () => {
  const runs = [];
  let server = null;
  const spawn = (cmd, args, o) => {
    runs.push({cmd, args, o});
    server = fakeServer({'tools/list': {tools: [{name: 'sentry_to_linear'}]}, 'tools/call': {isError: false, structuredContent: {issues: []}}});
    return server.child;
  };
  const cl = chLocal({home: '/home/m/walk-home', env: {}, platform: 'linux', spawn, node: '/usr/bin/node'});
  const rt = await cl.start();
  assert.deepStrictEqual(runs.map((r) => [r.cmd, ...r.args]), [['/usr/bin/node', path.join('/home/m/walk-home', 'bin', 'ch-local.js'), 'start', '--stdio']]);
  assert.strictEqual(runs[0].o.env.COUNTINGHOUSE_HOME, '/home/m/walk-home');
  assert.deepStrictEqual(await rt.run({projects: ['web'], window: 1}), {isError: false, structuredContent: {issues: []}});
  const call = server.got.find((m) => m.method === 'tools/call');
  assert.deepStrictEqual([call.params.name, call.params.arguments], ['sentry_to_linear', {projects: ['web'], window: 1}]);
});

test('a server that ends before it says it is ready fails the start', async () => {
  const {EventEmitter} = require('node:events');
  const {PassThrough} = require('node:stream');
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), {stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, exitCode: null, signalCode: null});
    setImmediate(() => { child.exitCode = 1; child.emit('exit', 1, null); });
    return child;
  };
  const cl = chLocal({home: '/home/m/walk-home', env: {}, platform: 'linux', spawn, node: 'node'});
  await assert.rejects(cl.start(), /the runtime did not say it is ready/);
});

test('the servers the walk started and has not stopped are stopped by stopAll, as an interrupted walk does', async () => {
  const stopped = [];
  const spawn = () => fakeServer({'tools/list': {tools: []}}).child;
  const cl = chLocal({home: '/home/m/walk-home', env: {}, platform: 'linux', spawn, node: 'node', stopRun: async (rt) => stopped.push(rt)});
  const a = await cl.start();
  const b = await cl.start();
  await cl.stop(a);
  await cl.stopAll();
  assert.deepStrictEqual(stopped, [a, b]);
  await cl.stopAll();
  assert.strictEqual(stopped.length, 2);
});
