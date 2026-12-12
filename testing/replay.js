'use strict';
// The replayer for pack 2's recorded replay: a set testing/record.js wrote -> the stand-in's answer functions.
//   const r = fromRecording(dir);
//   makeStandIn({linear: r.linear, sentry: r.sentry, clock, ...});   // r.run is run.json: {at, input, settings}
//   ... the same run ...
//   r.done();   // throws unless every recorded call was asked for, in order, with the arguments recorded
// Each remote's calls are served in the order they were recorded. A call whose tool or arguments differ from the
// next recorded one is a mismatch: it is answered as a transport failure (so the run takes its failure path, never
// a wrong answer) and done() names it. A time in the arguments matches within TIME_SLACK_MS: the live run's clock
// moved between calls, and the replay's need not move the same way.
const fs = require('node:fs');
const path = require('node:path');

const TIME_SLACK_MS = 60 * 1000;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

function sameValue(a, b) {
  if (typeof a === 'string' && typeof b === 'string' && ISO.test(a) && ISO.test(b)) return Math.abs(Date.parse(a) - Date.parse(b)) <= TIME_SLACK_MS;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (a != null && b != null && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    return sameValue(ka, kb) && ka.every((k) => sameValue(a[k], b[k]));
  }
  return a === b;
}

function fromRecording(dir) {
  const files = fs.readdirSync(dir).filter((f) => /^\d{3}-[a-z]+-[a-z_]+\.json$/.test(f)).sort();
  const queues = {linear: [], sentry: []};
  for (const file of files) {
    const doc = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const remote = doc._recorded.remote;
    if (!Object.prototype.hasOwnProperty.call(queues, remote)) throw new Error(`fromRecording: ${file}: a remote the stand-in does not serve`);
    queues[remote].push({file, tool: doc._recorded.tool, args: doc.request.arguments, result: doc.result, transport: doc.transport === 'failed'});
  }
  const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
  const mismatches = [];
  const served = {linear: 0, sentry: 0};
  const serve = (remote) => (tool, args) => {
    const next = queues[remote][served[remote]];
    if (next == null) {
      mismatches.push(`${remote}/${tool}: a call past the recording's end`);
      return new Error('replay: no recorded answer');
    }
    served[remote]++;
    if (next.tool !== tool || !sameValue(JSON.parse(JSON.stringify(args == null ? {} : args)), next.args)) {
      mismatches.push(`${next.file}: asked ${remote}/${tool} with other arguments than recorded`);
      return new Error('replay: not the recorded call');
    }
    if (next.transport) return new Error('replay: a transport failure, as recorded');
    return JSON.parse(JSON.stringify(next.result));
  };
  function done() {
    const unasked = [];
    for (const remote of Object.keys(queues)) for (const e of queues[remote].slice(served[remote])) unasked.push(e.file);
    if (mismatches.length > 0 || unasked.length > 0) {
      throw new Error(`replay: ${mismatches.length} mismatch(es), ${unasked.length} recorded call(s) never asked\n${[...mismatches, ...unasked.map((f) => `${f}: never asked`)].join('\n')}`);
    }
  }
  return {linear: serve('linear'), sentry: serve('sentry'), run, done, files};
}

module.exports = {fromRecording, TIME_SLACK_MS};
