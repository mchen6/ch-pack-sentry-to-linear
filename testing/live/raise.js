'use strict';
// The fixture app's raise, as the driver runs it (the fixture app raises known errors into the test
// Sentry projects). The app is found at the folder the run's config names; each project's DSN file is passed by path
// and read only by the app. The answer is the count of events sent and when; the app's lines stay in memory.
//   await raise({fixtureDir, plan: {set, only, project, team, linkSet, seed, count, org, otherShortId}, run, dsns: {a, b, c}})
const path = require('node:path');
const {spawn} = require('node:child_process');

const OPTIONS = {only: '--only', project: '--project', team: '--team', linkSet: '--link-set', seed: '--seed', count: '--count', org: '--org', otherShortId: '--other-short-id'};

function argvOf(plan, run, dsns) {
  const argv = ['--set', plan.set, '--run', run];
  for (const [k, v] of Object.entries(plan)) {
    if (k === 'set') continue;
    if (!Object.hasOwn(OPTIONS, k)) throw new Error(`the raise plan's option ${k} is not one the driver passes`);
    argv.push(OPTIONS[k], Array.isArray(v) ? v.join(',') : String(v));
  }
  for (const [p, file] of Object.entries(dsns)) argv.push('--dsn', `${p}=${file}`);
  return argv;
}

function raise({fixtureDir, plan, run, dsns}) {
  const argv = argvOf(plan, run, dsns);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(fixtureDir, 'bin', 'raise.js'), ...argv], {cwd: fixtureDir, stdio: ['ignore', 'pipe', 'pipe']});
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.resume();
    child.once('error', (e) => reject(new Error(`the fixture app could not be started (${e.code || e.name})`)));
    child.once('close', (code) => {
      const lines = out.split('\n').filter((l) => l.trim() !== '').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((l) => l != null && typeof l.sent === 'boolean');
      const notSent = lines.filter((l) => l.sent !== true).length;
      if (lines.length === 0) return reject(new Error(`the raise reported no event (exited ${code})`));
      if (notSent > 0) return reject(new Error(`${notSent} of ${lines.length} events were not sent`));
      if (code !== 0) return reject(new Error(`the fixture app exited ${code}`));
      resolve({sent: lines.length, at: new Date().toISOString()});
    });
  });
}

module.exports = {argvOf, raise};
