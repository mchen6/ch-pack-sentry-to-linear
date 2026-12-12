'use strict';
// Recorded replay: testing/record.js keeps a run's answers safe to publish, and testing/replay.js serves
// them back through the stand-in, so the E2E paths run on every push without credentials.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {fromRecording} = require('../testing/replay');
const {makeRecorder, keysFromProbeFiles, RecordingRefused} = require('../testing/record');
const seed = require('./fixtures/replay-seed');

const SETS = path.join(__dirname, 'fixtures', 'replay');
let tmp;
test.before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-pack-replay-')); });
test.after(() => fs.rmSync(tmp, {recursive: true, force: true}));
const freshDir = () => fs.mkdtempSync(path.join(tmp, 'set-'));
const readAll = (dir) => fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');

// Replay the set in `dir` through the handler: -> {output, standIn}, after done() found every call as recorded
async function replay(dir) {
  const r = fromRecording(dir);
  const got = await seed.runOnce({linear: r.linear, sentry: r.sentry}, r.run.settings);
  r.done();
  return got;
}

test('a recorded run replays through the installed parts to the same answer, renamed as the recording was', async () => {
  const dir = freshDir();
  const live = await seed.recordSeed(dir);
  // the run wrote: a create for ACME-API-1 and ACME-API-3, a comment on the issue holding ACME-API-2's link
  assert.deepStrictEqual(live.output.written.map((w) => [w.shortId, w.kind]).sort(),
    [['ACME-API-1', 'create'], ['ACME-API-2', 'comment'], ['ACME-API-3', 'create']]);
  const again = await replay(dir);
  assert.deepStrictEqual(again.output, live.recorder.rewrite(live.output));
  assert.strictEqual(again.standIn.violations.length, 0);
});

test('a recording keeps only the fields the parts read, with every name and id made fictional', async () => {
  const dir = freshDir();
  await seed.recordSeed(dir);
  const all = readAll(dir);
  for (const p of seed.PRIVATE) assert.ok(!all.includes(p), `a planted private value is in the recording (${seed.PRIVATE.indexOf(p)})`);
  for (const k of ['createdBy', 'createdById', 'author', 'gitBranchName', 'server_name', 'vars', 'permalink', 'stateHistory']) {
    assert.ok(!all.includes(`"${k}"`) && !all.includes(`\\"${k}\\"`), `a dropped field is in the recording: ${k}`);
  }
  assert.ok(all.includes('acme-example.sentry.io') && all.includes('linear.app/acme-example/') && all.includes('ENG-'), 'the renames are there');
  assert.ok(!all.includes(seed.ORG) && !all.includes(seed.WORKSPACE) && !all.includes(`${seed.TEAM_KEY}-`), 'the names as they were are gone');
  for (const u of all.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)) assert.match(u, /^00000000-0000-4000-a000-\d{12}$/);
  // the frame's absPath: there, but not its value; the assignee: a made name
  assert.ok(all.includes('"absPath": "removed"') && all.includes('Example Person 1'));
});

test('the committed sets replay, each to its end', async () => {
  const sets = fs.readdirSync(SETS).filter((d) => fs.statSync(path.join(SETS, d)).isDirectory());
  assert.ok(sets.length >= 1, 'there is a committed set');
  for (const d of sets) {
    const {standIn} = await replay(path.join(SETS, d));
    assert.ok(standIn.writes().length > 0, `${d}: the replay reached the writes`);
  }
});

test('the recorder refuses a set, writing nothing, and names the file and the check but never the value', async (t) => {
  // built at run time: a key's value as the key files would hold it, and a token's shape
  const secret = ['ch', 'probe', 'value', String(process.pid), 'x'.repeat(8)].join('-');
  const lin = ['lin', 'api', 'Z'.repeat(20)].join('_');
  const cases = [
    ['a value from the key files', {secrets: [secret], title: `TimeoutError ${secret}`}],
    ['a credential\'s shape', {title: `TimeoutError ${lin}`}],
    // (a name not the run's assignee: an assignee's name is renamed in free text before the check)
    ['free text not on the list', {title: 'TimeoutError for Test Person'}],
    ['a credential\'s shape', {title: `TimeoutError at ${['https://u', 'p@acme-api.invalid'].join(':')}/x`}]
  ];
  for (const [check, c] of cases) {
    await t.test(check, async () => {
      const dir = path.join(freshDir(), 'out');
      const r = makeRecorder({secrets: c.secrets || [], org: seed.ORG, workspace: seed.WORKSPACE, teamKey: seed.TEAM_KEY, freeText: seed.seedFreeText});
      const sentry = r.wrap('sentry', (tool, args) => {
        const a = seed.sentry(tool, args);
        if (tool !== 'search_issues') return a;
        const s = {issues: [{...a.structuredContent.issues[0], title: c.title}]};
        return {content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s};
      });
      await seed.runOnce({linear: r.wrap('linear', seed.linear()), sentry});
      assert.throws(() => r.write(dir, {at: seed.T0, input: seed.INPUT, settings: seed.SETTINGS}), (e) => {
        assert.ok(e instanceof RecordingRefused, e.message);
        assert.ok(e.check.startsWith(check), `${e.check} is ${check}`);
        assert.match(e.file, /^\d{3}-(linear|sentry)-[a-z_]+\.json$/);
        assert.ok(!e.message.includes(c.title) && !(c.secrets || []).some((s) => e.message.includes(s)), 'the refusal holds no value');
        return true;
      });
      assert.ok(!fs.existsSync(dir), 'nothing was written');
    });
  }
});

test('a replay asked for another call than recorded answers it as a transport failure, and done() names it', async () => {
  const dir = freshDir();
  await seed.recordSeed(dir);
  const r = fromRecording(dir);
  const first = r.linear('get_team', {query: 'OTHER'});
  assert.ok(first instanceof Error);
  assert.throws(() => r.done(), (e) => {
    assert.match(e.message, /006-linear-get_team\.json: asked linear\/get_team with other arguments than recorded/);
    assert.match(e.message, /001-sentry-find_organizations\.json: never asked/);
    return true;
  });
});

// One seed run whose Sentry answer `tool` is changed by `change(answer)`, recorded with `opts`; -> the recorder
async function recordChanged(tool, change, opts = {}) {
  const r = makeRecorder({secrets: [], org: seed.ORG, workspace: seed.WORKSPACE, teamKey: seed.TEAM_KEY, freeText: seed.seedFreeText, ...opts});
  const sentry = r.wrap('sentry', (t, args) => {
    const a = seed.sentry(t, args);
    if (t !== tool) return a;
    const s = change(JSON.parse(JSON.stringify(a.structuredContent)));
    return {content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s};
  });
  await seed.runOnce({linear: r.wrap('linear', seed.linear()), sentry});
  return r;
}
const refusedWith = (check) => (e) => {
  assert.ok(e instanceof RecordingRefused, e.message);
  assert.ok(e.check.startsWith(check), `${e.check} is ${check}`);
  return true;
};

test('a field of another shape than the part reads refuses the set: tags as a map, an assignee as an object, a title as a document', async () => {
  for (const [tool, change] of [
    ['get_issue_details', (s) => ({...s, event: {...s.event, tags: {level: 'error', server_name: 'srv-private-7'}}})],
    ['search_issues', (s) => ({issues: [{...s.issues[0], assignedTo: {type: 'user', name: 'Pat Example', email: 'pat@acme-api.invalid'}}]})],
    ['search_issues', (s) => ({issues: [{...s.issues[0], title: {type: 'doc', content: [{text: 'Pat Example'}]}}]})]
  ]) {
    const dir = path.join(freshDir(), 'out');
    const r = await recordChanged(tool, change);
    assert.throws(() => r.write(dir, {at: seed.T0, input: seed.INPUT, settings: seed.SETTINGS}), refusedWith('a field of another shape than the part reads'));
    assert.ok(!fs.existsSync(dir), 'nothing was written');
  }
});

test('a free-text check that throws refuses the set', async () => {
  const dir = path.join(freshDir(), 'out');
  const r = await recordChanged('search_issues', (s) => s, {freeText: (v) => { if (v.includes('upstream request 3')) throw new TypeError('no'); return true; }});
  assert.throws(() => r.write(dir, {at: seed.T0, input: seed.INPUT, settings: seed.SETTINGS}), refusedWith('the free-text check failed'));
  assert.ok(!fs.existsSync(dir), 'nothing was written');
});

test('another org the key sees is renamed too, and a slug inside a longer slug is left as it is', async () => {
  const dir = freshDir();
  const r = await recordChanged('find_organizations', (s) => ({...s, organizations: [...s.organizations,
    {slug: 'client-example', regionUrl: 'https://us.sentry.io', webUrl: 'https://client-example.sentry.io'}]}));
  r.write(dir, {at: seed.T0, input: seed.INPUT, settings: seed.SETTINGS});
  const all = readAll(dir);
  assert.ok(!all.includes('client-example') && all.includes('other-example-'), 'the other org is renamed');
  // acme-example-* would be another slug: none here, but the project acme-api is kept whole
  assert.ok(all.includes('acme-api') && !all.includes('acme-example-api'));
});

test('the recorder takes no name too short to rename, and no key folder by default', () => {
  assert.throws(() => makeRecorder({org: 'acm', freeText: () => true}), TypeError);
  // a name that is already its made one could not be told from it: refused
  assert.throws(() => makeRecorder({org: 'acme-example', freeText: () => true}), /already its made name/);
  assert.throws(() => makeRecorder({org: seed.ORG, teamKey: 'ENG', freeText: () => true}), /already its made name/);
  assert.throws(() => makeRecorder({org: seed.ORG, secrets: ['short'], freeText: () => true}), TypeError);
  const saved = process.env.CH_KEYS_DIR;
  delete process.env.CH_KEYS_DIR;
  try { assert.throws(() => keysFromProbeFiles(), TypeError); } finally { if (saved !== undefined) process.env.CH_KEYS_DIR = saved; }
});

test('the key values come from a folder given: a whole line, a NAME= value, and a url\'s key wherever it sits', () => {
  const dir = freshDir();
  // built at run time: no key-shaped literal in the repository
  const a = ['k', 'a'.repeat(12)].join('');
  const b = ['k', 'b'.repeat(12)].join('');
  const c = ['k', 'c'.repeat(12)].join('');
  fs.writeFileSync(path.join(dir, 'one'), `${a}\n`);
  fs.writeFileSync(path.join(dir, 'two'), `SOME_TOKEN=${b}\n`);
  fs.writeFileSync(path.join(dir, 'three'), `dsn: https://${c}@o1.ingest.acme-api.invalid/2\n`);
  const keys = keysFromProbeFiles(dir);
  for (const k of [a, b, c]) assert.ok(keys.includes(k));
});
