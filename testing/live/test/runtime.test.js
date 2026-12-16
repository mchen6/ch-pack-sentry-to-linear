'use strict';
// The live driver's runtime: the package as packed, with its parts as installed, in the runtime this repository pins,
// each key read from the file the run's config names. Here each remote is a local stand-in (an origin map), so no
// call leaves this machine; a live run passes no origin map.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {startRun, stopRun, REMOTES} = require('../runtime');
const {standIn, closeStandIn} = require('./http-stand-in');
const A = require('../../linear-answers');

// Synthetic, built at run time.
const tokenOf = (name) => ['fake', name, 'token', 'Q'.repeat(24)].join('-');
const structured = (body) => ({content: [{type: 'text', text: 'see structuredContent'}], structuredContent: body});
const ORG = 'acme-example';

async function withRun({keys, before = () => {}}, fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-p2-live-'));
  const standIns = {};
  let rt = null;
  try {
    for (const name of Object.keys(REMOTES)) standIns[name] = await standIn(name, REMOTES[name].tools);
    const credentials = {};
    for (const name of keys) {
      credentials[name] = path.join(home, `${name}-key`);
      fs.writeFileSync(credentials[name], `${tokenOf(name)}\n`, {mode: 0o600});
    }
    const config = {sentryOrg: ORG, linearTeam: 'ENG', credentials};
    before(path.join(home, 'rt'));
    rt = await startRun({home: path.join(home, 'rt'), config, originMap: Object.fromEntries(Object.entries(standIns).map(([n, s]) => [n, s.url]))});
    await fn(rt, standIns);
  } finally {
    await stopRun(rt);
    for (const s of Object.values(standIns)) await closeStandIn(s);
    fs.rmSync(home, {recursive: true, force: true});
  }
}

test('each key is read from its file and sent to its remote as the part declares', {timeout: 180000}, async () => {
  await withRun({keys: ['sentry', 'linear']}, async (rt, standIns) => {
    assert.ok(rt.enforced, 'the runtime said its sandbox mode is enforce');
    standIns.sentry.route = async (tool) => (tool === 'find_organizations'
      ? structured({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null})
      : structured({issues: []}));
    standIns.linear.route = async () => A.getTeamAnswer();
    const r = await rt.run({projects: ['acme-api']});
    assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
    assert.strictEqual(r.structuredContent.summary, 'Sentry returned no unresolved issue in the window for the projects asked. If you expected some, check the project names, and that your Sentry key\'s user is a member of those projects.');
    assert.ok(standIns.sentry.calls.length > 0 && standIns.linear.calls.length > 0);
    for (const c of standIns.sentry.calls) assert.strictEqual(c.authorization, `Sentry-Bearer ${tokenOf('sentry')}`);
    for (const c of standIns.linear.calls) assert.strictEqual(c.authorization, `Bearer ${tokenOf('linear')}`);
    assert.deepStrictEqual(standIns.github.calls, []);
  });
});

test('a run whose config names a key file that is missing is refused before the runtime starts', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-p2-live-'));
  try {
    await assert.rejects(startRun({home, config: {sentryOrg: ORG, linearTeam: 'ENG', credentials: {sentry: path.join(home, 'none')}}}),
      /the sentry key file can't be read/);
  } finally {
    fs.rmSync(home, {recursive: true, force: true});
  }
});

test('a config naming a remote the package has no part for is refused', async () => {
  await assert.rejects(startRun({home: os.tmpdir(), config: {credentials: {other: '/x'}}}), /no part for remote other/);
});

test('each start copies exactly the packed files: what an earlier copy left in the home\'s packs is gone, and its module data is kept', {timeout: 180000}, async () => {
  const put = (f) => { fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f, 'left'); };
  const left = [['packs', 'ch-access-linear', 'lib', 'dropped.js'], ['packs', 'ch-step-dropped', 'package.json']];
  const kept = ['module_data', '@countinghouse', 'ch-access-linear', 'data', 'kept.txt'];
  await withRun({keys: ['sentry', 'linear'], before: (home) => { for (const f of [...left, kept]) put(path.join(home, ...f)); }}, async (rt) => {
    for (const f of left) assert.strictEqual(fs.existsSync(path.join(rt.home, ...f)), false, f.join('/'));
    assert.ok(fs.existsSync(path.join(rt.home, 'packs', 'ch-access-linear', 'package.json')));
    assert.strictEqual(fs.readFileSync(path.join(rt.home, ...kept), 'utf8'), 'left');
  });
});
