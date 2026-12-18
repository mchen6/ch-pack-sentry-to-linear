'use strict';
// The live deps built from a run's config: which client each read goes through, the runtime started with the row's
// key and always stopped, the raise stamped with the time before it, the send log written to the config's file.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {wire} = require('../wire');
const {REMOTES} = require('../runtime');
const tmpDir = require('./tmp-dirs').tmpDirs();

const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
const OTHER_TEAM = 'b1b2c3d4-0000-4000-8000-0123456789ab';
const NOW = Date.parse('2026-12-26T18:05:00Z');
const page = (key, items) => ({isError: false, json: [{[key]: items, hasNextPage: false}]});

function setup({issues = []} = {}) {
  const dir = tmpDir('ch-p2-live-wire-');
  const file = (n) => path.join(dir, n);
  const config = {home: file('home'), record: file('record.json'), sendLog: file('sends.md'), session: 'C', timeZone: 'America/Los_Angeles', fixtureDir: file('fixture'), markerPrefix: 'mk-',
    sentry: {keyFile: file('s'), dsns: {a: file('da'), b: file('db'), c: file('dc')}},
    linear: {team: 'EXA', otherTeam: 'EXB', readKeyFile: file('lr'), teamKeyFile: file('lt'), otherTeamFixture: 'EXB-1'}, settings: {}};
  for (const [k, id] of [['da', 11], ['db', 12], ['dc', 13]]) fs.writeFileSync(file(k), `https://fakepublic0001@o1.ingest.acme-example.invalid/${id}\n`);
  // the fixture app's sets: its marker is 'mk-' and the run id, as the config's prefix says
  fs.mkdirSync(path.join(config.fixtureDir, 'lib'), {recursive: true});
  fs.writeFileSync(path.join(config.fixtureDir, 'lib', 'sets.js'), "module.exports = {setOf: (name, run) => [{spec: {marker: `mk-${run}`, message: 'm'}}]};");
  const opened = [];
  const calls = [];
  const open = async ({url, scheme, keyFile}) => {
    const who = keyFile === config.sentry.keyFile ? 'sentry' : keyFile === config.linear.readKeyFile ? 'read' : 'team';
    opened.push({who, url, scheme});
    return {close: async () => { opened.push({closed: who}); }, call: async (tool, args) => {
      calls.push({who, tool, args});
      if (tool === 'get_team') return {isError: false, json: [{id: args.query === 'EXA' ? TEAM : OTHER_TEAM, key: args.query}]};
      if (tool === 'find_organizations') return {isError: false, json: [], structured: {organizations: [{slug: 'acme-example', regionUrl: null}], hasMore: false, nextCursor: null}};
      if (tool === 'find_projects') return {isError: false, json: [], structured: {projects: [{slug: {11: 'api', 12: 'web', 13: 'worker'}[args.query]}]}};
      if (tool === 'list_teams') return page('teams', [{id: TEAM}]);
      if (tool === 'list_issues') return page('issues', []);
      if (tool === 'search_issues') return {isError: false, json: [], structured: {issues}};
      return {isError: true, json: [], structured: null};
    }};
  };
  const started = [];
  const start = async ({home, config: c}) => { started.push({home, c}); return {run: async (args) => ({isError: false, structuredContent: {args}})}; };
  const stopped = [];
  const stop = async () => { stopped.push(1); };
  const raised = [];
  const raiseFn = async (r) => { raised.push(r); return {sent: 1, at: 'later'}; };
  return {config, open, start, stop, raiseFn, opened, calls, started, stopped, raised, now: () => NOW};
}

test('reads go through the read-only key and the Sentry key, each to its part\'s url under its scheme', async () => {
  const s = setup();
  const {deps, close} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  assert.strictEqual(deps.team, TEAM);
  await deps.reads.windowCreates();
  await deps.reads.unresolved('b');
  assert.deepStrictEqual(s.opened.slice(0, 2), [{who: 'sentry', url: REMOTES.sentry.url, scheme: 'Sentry-Bearer'}, {who: 'read', url: REMOTES.linear.url, scheme: 'Bearer'}]);
  assert.deepStrictEqual(s.calls.filter((c) => !['get_team', 'find_organizations', 'find_projects'].includes(c.tool)).map((c) => [c.who, c.tool]), [['read', 'list_issues'], ['sentry', 'search_issues']]);
  assert.match(s.calls.find((c) => c.tool === 'search_issues').args.query, /project:web /);
  await close();
  assert.deepStrictEqual(s.opened.filter((o) => o.closed).map((o) => o.closed).sort(), ['read', 'sentry']);
});

test('the run starts the runtime in the home with the row\'s key and no GitHub key, answers its structured result, and stops it', async () => {
  const s = setup();
  const {deps} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  const a = await deps.run({row: 'E1', runId: 'r', project: 'b'});
  assert.deepStrictEqual(a, {args: {projects: ['web'], window: 1}});
  assert.strictEqual(s.started[0].home, s.config.home);
  assert.deepStrictEqual(s.started[0].c.credentials, {sentry: s.config.sentry.keyFile, linear: s.config.linear.teamKeyFile});
  assert.strictEqual(s.started[0].c.sentryOrg, 'acme-example');
  assert.strictEqual(s.started[0].c.linearTeam, 'EXA');
  await deps.run({row: 'E8', runId: 'r', project: 'b', key: 'read'});
  assert.strictEqual(s.started[1].c.credentials.linear, s.config.linear.readKeyFile);
  assert.strictEqual(s.stopped.length, 2);
  const failing = setup();
  const w2 = await wire(failing.config, {open: failing.open, start: async () => ({run: async () => ({isError: true, content: [{type: 'text', text: 'x'}]})}), stop: failing.stop, raiseFn: failing.raiseFn, now: failing.now, sleep: async () => {}});
  await assert.rejects(w2.deps.run({row: 'E1', runId: 'r', project: 'b'}), /the tool answered an error/);
  assert.strictEqual(failing.stopped.length, 1);
});

test('the raise runs the fixture app with the row\'s plan and the DSN files, and its time is from before it', async () => {
  const s = setup();
  const {deps} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  const sent = await deps.raise({row: 'E1', runId: 'e1-1226', raise: {set: 'e1', project: 'b'}});
  assert.deepStrictEqual(s.raised, [{fixtureDir: s.config.fixtureDir, plan: {set: 'e1', project: 'b'}, run: 'e1-1226', dsns: s.config.sentry.dsns}]);
  assert.deepStrictEqual(sent, {sent: 1, at: new Date(NOW).toISOString(), lines: [], lost: false});
});

test('the raise gives the first line of each message with a line break, from the fixture app\'s own set for the row\'s plan', async () => {
  const s = setup();
  const {deps} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  fs.writeFileSync(path.join(s.config.fixtureDir, 'lib', 'sets.js'), `module.exports = {setOf: (name, run, o) => {
    if (name !== 'e11' || run !== 'e11-1226' || o.set !== 2 || o.project !== 'b') throw new Error('another set');
    return [{spec: {message: 'one line'}}, {spec: {message: 'first line\\nsecond'}}];
  }};`);
  delete require.cache[require.resolve(path.join(s.config.fixtureDir, 'lib', 'sets.js'))];
  const sent = await deps.raise({row: 'E11', runId: 'e11-1226', raise: {set: 'e11', project: 'b', linkSet: 2}});
  assert.deepStrictEqual([sent.lines, sent.lost], [['first line'], true]);
});

test('E11\'s calls go through the team key, and the send log gets its line', async () => {
  const s = setup();
  const {deps, close} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  const out = await deps.reads.refused({row: 'E11', runId: 'e11-1226'});
  assert.deepStrictEqual(Object.keys(out), ['get_issue', 'list_comments', 'save_comment']);
  assert.deepStrictEqual(s.calls.filter((c) => c.who === 'team').map((c) => c.tool), ['get_issue', 'list_comments', 'save_comment']);
  assert.match(fs.readFileSync(s.config.sendLog, 'utf8'), /^\| 12-26 \| 10:05 \| C \| linear \| 1 \| e11-1226 \| E11 refused comment \| 0 \|\n$/);
  await close();
  assert.ok(s.opened.some((o) => o.closed === 'team'));
});

test('a wiring that fails closes the clients it opened', async () => {
  const s = setup();
  s.config.linear.team = 'NOPE';
  const open = async (o) => { const c = await s.open(o); return {...c, call: async (tool, args) => (tool === 'get_team' ? {isError: false, json: []} : c.call(tool, args))}; };
  await assert.rejects(wire(s.config, {open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}}), /no team with the key NOPE/);
  assert.deepStrictEqual(s.opened.filter((o) => o.closed).map((o) => o.closed).sort(), ['read', 'sentry']);
});

test('a run\'s marker is the config\'s prefix and the run id', async () => {
  const s = setup();
  const {deps} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  assert.strictEqual(deps.markerOf({runId: 'e1-1226'}), 'mk-e1-1226');
  const bad = setup();
  delete bad.config.markerPrefix;
  await assert.rejects(wire(bad.config, {open: bad.open, start: bad.start, stop: bad.stop, raiseFn: bad.raiseFn, now: bad.now, sleep: async () => {}}), /the config names no markerPrefix/);
});

test('E11\'s refused comment says what it is, as a pack 2 test', async () => {
  const s = setup();
  const {deps} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  await deps.reads.refused({row: 'E11', runId: 'r'});
  assert.strictEqual(s.calls.find((c) => c.tool === 'save_comment').args.body, 'refused-write check (pack 2 test)');
});

test('the org and the projects are found at run time and given back only as values for the guard', async () => {
  const s = setup();
  const w = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  assert.deepStrictEqual(w.private.sort(), ['acme-example', 'api', 'web', 'worker']);
  assert.deepStrictEqual(s.calls.filter((c) => c.tool.startsWith('find_')).map((c) => [c.who, c.tool]), [['sentry', 'find_organizations'], ['sentry', 'find_projects'], ['sentry', 'find_projects'], ['sentry', 'find_projects']]);
});

test('the open holders and their marked comments are read through the Sentry key and the read-only key', async () => {
  const at = '2026-12-26T17:00:00Z';
  const s = setup({issues: [{shortId: 'WORKER-1', lastSeen: at}]});
  const {deps} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  assert.deepStrictEqual(await deps.reads.openHolders('c'), []);
  assert.deepStrictEqual(s.calls.filter((c) => ['search_issues', 'list_issues'].includes(c.tool)).map((c) => [c.who, c.tool]), [['sentry', 'search_issues'], ['read', 'list_issues']]);
  assert.strictEqual(typeof deps.reads.markedComments, 'function');
  // (the settle's waits after a run go through the sleep given)
  assert.strictEqual(typeof deps.sleep, 'function');
});

test('the walk\'s pre-check searches the project through the Sentry key and each issue\'s link in the team through the read-only key', async () => {
  const at = '2026-12-26T17:00:00Z';
  const s = setup({issues: [{shortId: 'WORKER-1', lastSeen: at}]});
  const {deps} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  assert.deepStrictEqual(await deps.reads.openMatches('c'), {issues: 1, open: 0, undecided: 0});
  const used = s.calls.filter((c) => ['search_issues', 'list_issues'].includes(c.tool));
  assert.deepStrictEqual(used.map((c) => [c.who, c.tool]), [['sentry', 'search_issues'], ['read', 'list_issues']]);
  assert.match(used[0].args.query, /project:worker /);
  assert.deepStrictEqual([used[1].args.team, used[1].args.query], [TEAM, '"https://acme-example.sentry.io/issues/WORKER-1"']);
});

test('a walk row\'s secrets and tags: the fixture\'s own entries for the run id and its --only, each line checked and its kinds named by the pinned redact', async () => {
  const s = setup();
  const lib = path.join(s.config.fixtureDir, 'lib');
  fs.mkdirSync(lib, {recursive: true});
  const aws = ['AK', 'IA'].join('') + 'IOSFODNN7EXAMPLE';
  const gh = ['ghp', '_'].join('') + '0'.repeat(36);
  fs.writeFileSync(path.join(lib, 'secret-shapes.js'), `module.exports = {shapes: () => [{line: 'AWS_ACCESS_KEY_ID=${aws}', secret: '${aws}'}, {line: 'plain words', secret: 'words'}, {line: 'GITHUB_TOKEN=${gh}', secret: '${gh}'}]};`);
  // (in set order, each entry once, as the fixture's setOf gives them)
  fs.writeFileSync(path.join(lib, 'sets.js'), `module.exports = {setOf: (name, run, o) => (name === 'e1' ? [{spec: {marker: 'mk-' + run, message: 'm'}}]
    : name === 'e9' && run.startsWith('walk-') ? [...new Set(o.only)].sort((a, b) => a - b).map((n) => ({spec: {message: n === 5 ? 'AWS_ACCESS_KEY_ID=${aws}' : n === 7 ? 'GITHUB_TOKEN=${gh} AWS_ACCESS_KEY_ID=${aws}' : 'plain words'}}))
    : (() => { throw new Error('the fixture made no entries'); })())};`);
  const {deps} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  assert.deepStrictEqual(deps.secrets({row: 'K1', runId: 'walk-1231', raise: {set: 'e9', only: [5], project: 'b'}}), {secrets: [aws], tags: ['<awsKey>']});
  assert.deepStrictEqual(deps.secrets({row: 'K1', runId: 'walk-1231', raise: {set: 'e9', only: [7], project: 'b'}}), {secrets: [aws, gh], tags: ['<awsKey>', '<githubToken>']});
  assert.deepStrictEqual(deps.secrets({row: 'K1', runId: 'walk-1231', raise: {set: 'e9', only: [5, 12], project: 'b'}}),
    {refused: 'entry 12 of the walk\'s set holds no secret line that redact masks'});
  assert.deepStrictEqual(deps.secrets({row: 'K1', runId: 'walk-1231', raise: {set: 'e9', only: [12, 5], project: 'b'}}),
    {refused: 'entry 12 of the walk\'s set holds no secret line that redact masks'});
  assert.deepStrictEqual(deps.secrets({row: 'E9', runId: 'e9-1226', raise: {set: 'e9'}}), {secrets: [aws, 'words', gh]});
  assert.deepStrictEqual(deps.secrets({row: 'K1', runId: 'w', raise: {set: 'e9', only: [5], project: 'b'}}),
    {refused: 'the walk\'s set couldn\'t be made for its run id: the fixture made no entries'});
});

test('wiring refuses a markerPrefix that is not the marker the fixture app puts in its titles, naming neither', async () => {
  const s = setup();
  s.config.markerPrefix = 'other-';
  await assert.rejects(wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}}),
    (e) => /the config's markerPrefix is not the marker the fixture app puts in its titles/.test(e.message) && !/other-|mk-/.test(e.message));
});

test('wiring gives the org it found, for the walk\'s setting, and keeps it among the values the output never shows', async () => {
  const s = setup();
  const w = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  assert.strictEqual(w.org, 'acme-example');
  assert.ok(w.private.includes('acme-example'));
  await w.close();
});

test('a walk row\'s tags are what redact shows in each kept line that the line did not already hold, the bearer, URL and address kinds included', async () => {
  const s = setup();
  const lib = path.join(s.config.fixtureDir, 'lib');
  const aws = ['AK', 'IA'].join('') + 'IOSFODNN7EXAMPLE';
  const PASS = ['pass', 'example', '0000'].join('-');
  // (put together here, so the file holds no URL with a password)
  const lines = {bearer: `Authorization: Bearer ${'fakeBearerQ'.repeat(3)}`, url: `DATABASE_URL=postgres:${'//'}${['user-example', PASS].join(':')}${'@'}db.invalid/x`, aws: `see <apiKey> AWS_ACCESS_KEY_ID=${aws}`, address: 'refused from 192.0.2.7'};
  fs.writeFileSync(path.join(lib, 'secret-shapes.js'), `module.exports = {shapes: () => [
    {line: ${JSON.stringify(lines.bearer)}, secret: ${JSON.stringify('fakeBearerQ'.repeat(3))}},
    {line: ${JSON.stringify(lines.url)}, secret: ${JSON.stringify(PASS)}},
    {line: ${JSON.stringify(lines.aws)}, secret: '${aws}'},
    {line: ${JSON.stringify(lines.address)}, secret: '192.0.2.7'}]};`);
  fs.writeFileSync(path.join(lib, 'sets.js'), `module.exports = {setOf: (name, run, o) => (name === 'e1' ? [{spec: {marker: 'mk-' + run, message: 'm'}}]
    : [...new Set(o.only)].sort((a, b) => a - b).map((n) => ({spec: {message: n === 5 ? ${JSON.stringify(lines.bearer)} : ${JSON.stringify([lines.url, lines.aws, lines.address].join(' '))}}})))};`);
  const {deps} = await wire(s.config, {open: s.open, start: s.start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  assert.deepStrictEqual(deps.secrets({row: 'K1', runId: 'walk-1231', raise: {set: 'e9', only: [5, 12], project: 'b'}}).tags, ['<token>', '<basicAuth>', '<awsKey>', '<ipv4>']);
});

test('the walk\'s look calls the look tool, and a row with a file passes it to the filing tool', async () => {
  const s = setup();
  const calls = [];
  const start = async () => ({run: async (args) => { calls.push(['sentry_to_linear', args]); return {isError: false, structuredContent: {}}; },
    call: async (name, args) => { calls.push([name, args]); return {isError: false, structuredContent: {}}; }});
  const {deps} = await wire(s.config, {open: s.open, start, stop: s.stop, raiseFn: s.raiseFn, now: s.now, sleep: async () => {}});
  await deps.run({row: 'K0', runId: 'r', project: 'b', look: true});
  await deps.run({row: 'K1', runId: 'r', project: 'b', file: ['WEB-1', 'WEB-2']});
  await deps.run({row: 'K2', runId: 'r', project: 'b'});
  assert.deepStrictEqual(calls, [['sentry_to_linear_lookup', {projects: ['web'], window: 1}], ['sentry_to_linear', {projects: ['web'], window: 1, file: ['WEB-1', 'WEB-2']}],
    ['sentry_to_linear', {projects: ['web'], window: 1}]]);
});
