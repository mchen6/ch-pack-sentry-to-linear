'use strict';
// The driver's command: node testing/live/cli.js --config <file> --block <file> [--dry-run]. Its output goes through
// the guard; the clients are closed whatever happens. wire and runBlock are fakes here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {main} = require('../cli');
const tmpDir = require('./tmp-dirs').tmpDirs();

const KEY = ['fake', 'live', 'key', 'value', '1'].join('-');

const FIXTURE_COMMIT = 'f'.repeat(40);

function setup(result, {fixture = {commit: FIXTURE_COMMIT}} = {}) {
  const dir = tmpDir('ch-p2-live-cli-');
  const f = (n, v) => { const p = path.join(dir, n); fs.writeFileSync(p, v); return p; };
  const keyFiles = {s: f('s', KEY), lr: f('lr', 'fake-read-key-0002'), lt: f('lt', 'fake-team-key-0003'), da: f('da', 'https://fakepublic0004@o1.ingest.acme-example.invalid/1')};
  const committed = f('committed.md', '');
  const config = f('config.json', JSON.stringify({home: path.join(dir, 'home'), record: path.join(dir, 'r.json'), sendLog: path.join(dir, 'l.md'), committedLog: committed, session: 'C', timeZone: 'UTC', fixtureDir: dir, fixtureCommit: FIXTURE_COMMIT,
    sentry: {keyFile: keyFiles.s, dsns: {a: keyFiles.da}}, linear: {team: 'EXA', readKeyFile: keyFiles.lr, teamKeyFile: keyFiles.lt}}));
  const block = f('block.json', JSON.stringify({id: 'b1', rows: []}));
  const seen = {closed: 0, dry: null, printed: [], wired: 0, fixtureAsked: []};
  const io = {
    fixtureAt: (o) => { seen.fixtureAsked.push(o); return fixture; },
    wireFn: async () => { seen.wired += 1; return {deps: {}, private: ['org-slug-found'], close: async () => { seen.closed += 1; }}; },
    runBlockFn: async (b, deps) => { seen.dry = deps.dry === true; if (result instanceof Error) throw result; return result; },
    print: (t) => seen.printed.push(t),
  };
  return {config, block, seen, io, dir};
}

test('the block\'s result is printed as JSON, the clients closed, and the code 0 when every row passed', async () => {
  const s = setup({rows: [{row: 'E1', pass: true, failures: [], counts: {}}]});
  assert.strictEqual(await main(['--config', s.config, '--block', s.block], s.io), 0);
  assert.deepStrictEqual(JSON.parse(s.seen.printed[0]).rows[0].row, 'E1');
  assert.strictEqual(s.seen.closed, 1);
  assert.strictEqual(s.seen.dry, false);
  assert.ok(fs.existsSync(path.join(s.dir, 'home')));
});

test('a failed row, a refusal or a stop gives the code 1; --dry-run sets the dry run', async () => {
  const s = setup({rows: [], refused: 'no'});
  assert.strictEqual(await main(['--config', s.config, '--block', s.block, '--dry-run'], s.io), 1);
  assert.strictEqual(s.seen.dry, true);
  const f = setup({rows: [{row: 'E1', pass: false, failures: ['x'], counts: {}}]});
  assert.strictEqual(await main(['--config', f.config, '--block', f.block], f.io), 1);
});

test('output holding a key is refused and nothing of it printed; so is an error\'s text', async () => {
  const s = setup({rows: [{row: 'E1', pass: true, failures: [`a ${KEY}`], counts: {}}]});
  assert.strictEqual(await main(['--config', s.config, '--block', s.block], s.io), 2);
  assert.deepStrictEqual(s.seen.printed, ['refused: the output would hold a key; nothing was written']);
  const e = setup(new Error(`bad ${KEY}`));
  assert.strictEqual(await main(['--config', e.config, '--block', e.block], e.io), 2);
  assert.deepStrictEqual(e.seen.printed, ['refused: the output would hold a key; nothing was written']);
  assert.strictEqual(e.seen.closed, 1);
});

test('a DSN\'s key part counts as a key', async () => {
  const s = setup({rows: [{row: 'E1', pass: true, failures: ['fakepublic0004'], counts: {}}]});
  assert.strictEqual(await main(['--config', s.config, '--block', s.block], s.io), 2);
});

test('a missing option says how to run it', async () => {
  const s = setup({rows: []});
  assert.strictEqual(await main(['--config', s.config], s.io), 2);
  assert.match(s.seen.printed[0], /usage: node testing\/live\/cli.js --config <file> --block <file> \[--dry-run\]/);
});

test('a value the wiring found at run time is refused in the output', async () => {
  const s = setup({rows: [{row: 'E1', pass: true, failures: ['in org-slug-found'], counts: {}}]});
  assert.strictEqual(await main(['--config', s.config, '--block', s.block], s.io), 2);
});

test('a live block refuses to start while the local send log holds lines not yet committed; a dry run still runs', async () => {
  const s = setup({rows: []});
  fs.writeFileSync(path.join(s.dir, 'l.md'), '| 12-26 | 10:05 | C | sentry | 1 | r | E1 raise | 5 |\n');
  assert.strictEqual(await main(['--config', s.config, '--block', s.block], s.io), 1);
  assert.match(s.seen.printed[0], /the local send log holds 1 line not yet in the committed log: commit it first/);
  assert.strictEqual(s.seen.dry, null);
  assert.strictEqual(await main(['--config', s.config, '--block', s.block, '--dry-run'], s.io), 0);
});

test('a block, or a dry run, refuses to start unless the fixture app is at the commit the config names; nothing is made or opened', async () => {
  for (const more of [[], ['--dry-run']]) {
    const s = setup({rows: []}, {fixture: {why: 'the fixture has changes not committed'}});
    assert.strictEqual(await main(['--config', s.config, '--block', s.block, ...more], s.io), 1);
    assert.deepStrictEqual(s.seen.printed, ['the driver did not start: the fixture has changes not committed']);
    assert.deepStrictEqual(s.seen.fixtureAsked, [{dir: JSON.parse(fs.readFileSync(s.config, 'utf8')).fixtureDir, commit: FIXTURE_COMMIT}]);
    assert.strictEqual(s.seen.wired, 0);
    assert.strictEqual(s.seen.dry, null);
    assert.strictEqual(fs.existsSync(path.join(s.dir, 'home')), false);
  }
});
