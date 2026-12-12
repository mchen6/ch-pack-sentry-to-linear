'use strict';
// The fixture app's raise, as the driver runs it: its command line from a row's raise plan, and its result read from
// the app's own lines (every event sent, or the raise fails).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {argvOf, raise} = require('../raise');
const tmpDir = require('./tmp-dirs').tmpDirs();

const DSNS = {a: '/k/api-dsn', b: '/k/web-dsn', c: '/k/worker-dsn'};

test('the command line names the set, the run, the plan\'s options and each project\'s DSN file', () => {
  assert.deepStrictEqual(argvOf({set: 'e10', only: [5, 6], project: 'a', team: 'ENG'}, 'r1', DSNS),
    ['--set', 'e10', '--run', 'r1', '--only', '5,6', '--project', 'a', '--team', 'ENG', '--dsn', 'a=/k/api-dsn', '--dsn', 'b=/k/web-dsn', '--dsn', 'c=/k/worker-dsn']);
  assert.deepStrictEqual(argvOf({set: 'e11', linkSet: 2}, 'r1', DSNS).slice(0, 6), ['--set', 'e11', '--run', 'r1', '--link-set', '2']);
});

test('an option the plan does not know is refused', () => {
  assert.throws(() => argvOf({set: 'e1', bogus: 1}, 'r1', DSNS), /bogus/);
});

// a stand-in for the fixture app: prints one line per event, as bin/raise.js does
function fakeApp(lines, code = 0) {
  const dir = tmpDir('ch-p2-live-app-');
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin', 'raise.js'), `for (const l of ${JSON.stringify(lines)}) console.log(l); process.exit(${code});`);
  return dir;
}

test('a raise whose every event was sent answers their count and times', async () => {
  const app = fakeApp([JSON.stringify({set: 'e1', index: 1, project: 'a', eventId: 'x', sent: true})]);
  const r = await raise({fixtureDir: app, plan: {set: 'e1'}, run: 'r1', dsns: DSNS});
  assert.strictEqual(r.sent, 1);
  assert.ok(Number.isFinite(Date.parse(r.at)));
});

test('a raise with an event not sent, or a non-zero exit, fails', async () => {
  const notSent = fakeApp([JSON.stringify({index: 1, sent: true}), JSON.stringify({index: 2, sent: false})]);
  await assert.rejects(raise({fixtureDir: notSent, plan: {set: 'e1'}, run: 'r1', dsns: DSNS}), /1 of 2 events were not sent/);
  const exited = fakeApp([JSON.stringify({index: 1, sent: true})], 3);
  await assert.rejects(raise({fixtureDir: exited, plan: {set: 'e1'}, run: 'r1', dsns: DSNS}), /exited 3/);
  const none = fakeApp([]);
  await assert.rejects(raise({fixtureDir: none, plan: {set: 'e1'}, run: 'r1', dsns: DSNS}), /no event/);
});
