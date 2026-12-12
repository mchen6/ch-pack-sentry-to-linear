'use strict';
// The live driver's command:
//   node testing/live/cli.js --config <file> --block <file> [--dry-run]
// The config names the home, the record, the send log and the committed log it is copied into, the fixture app and the
// key files (see wire.js). Every run, a dry run too, refuses to start unless the fixture app is at the commit the config
// names with nothing changed; a live block also refuses while the send log holds a line the committed log doesn't. Both
// come before the home is made and before any call. The block file is the day's rows (see drive.js). It prints the block's result as JSON, through the guard: output holding a
// key's text is refused and none of it printed. Exit 0: every row passed; 1: a row failed, or the block was refused
// or stopped; 2: the output was refused, an option is missing, or the driver failed.
const fs = require('node:fs');
const {fixtureAt} = require('./fixture-at');
const {openHome} = require('./home');
const {makeGuard} = require('./guard');
const {runBlock} = require('./drive');
const {unlogged} = require('./live');

const USAGE = 'usage: node testing/live/cli.js --config <file> --block <file> [--dry-run]';
const readJson = (file, what) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`the ${what} file can't be read (${e.code || e.name})`); }
};
const keyFilesOf = (c) => [c.sentry.keyFile, c.linear.readKeyFile, c.linear.teamKeyFile, ...Object.values(c.sentry.dsns || {})].filter((f) => f != null);

function liveIo() {
  const {wire} = require('./wire');
  const {openClient} = require('./client');
  const {startRun, stopRun} = require('./runtime');
  const {raise} = require('./raise');
  return {
    fixtureAt,
    wireFn: (config) => wire(config, {open: openClient, start: startRun, stop: stopRun, raiseFn: raise, now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms))}),
    runBlockFn: runBlock,
    print: (t) => process.stdout.write(`${t}\n`),
  };
}

async function main(argv, io = liveIo()) {
  const opt = (name) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1]; };
  const configFile = opt('--config');
  const blockFile = opt('--block');
  if (configFile == null || blockFile == null) { io.print(USAGE); return 2; }
  let guard;
  let config;
  try {
    config = readJson(configFile, 'config');
    guard = makeGuard(keyFilesOf(config));
  } catch (e) {
    io.print(`the driver failed: ${e.message}`);
    return 2;
  }
  const say = (text) => {
    try { io.print(guard.check(text)); return true; } catch (e) { io.print(e.message); return false; }
  };
  let wired = null;
  const dry = argv.includes('--dry-run');
  try {
    const block = readJson(blockFile, 'block');
    const fixture = io.fixtureAt({dir: config.fixtureDir, commit: config.fixtureCommit});
    if (fixture.why != null) { say(`the driver did not start: ${fixture.why}`); return 1; }
    if (!dry) {
      const n = unlogged(config.sendLog, config.committedLog);
      if (n > 0) {
        say(n === 1 ? 'the local send log holds 1 line not yet in the committed log: commit it first'
          : `the local send log holds ${n} lines not yet in the committed log: commit them first`);
        return 1;
      }
    }
    openHome(config.home);
    wired = await io.wireFn(config);
    guard.also(wired.private || []);
    const result = await io.runBlockFn(block, {...wired.deps, dry});
    if (!say(JSON.stringify(result, null, 2))) return 2;
    const failed = result.refused != null || result.stopped != null || result.rows.some((r) => !r.pass);
    return failed ? 1 : 0;
  } catch (e) {
    say(`the driver failed: ${e.message}`);
    return 2;
  } finally {
    if (wired != null) await wired.close();
  }
}

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });

module.exports = {main};
