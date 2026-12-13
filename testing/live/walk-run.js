'use strict';
// The walk's one command, run in a new user (or, on Windows, a new home folder): it checks the key files and that
// the home is new, finds the Sentry org with the read key, installs ch-local with pack 1 and then pack 2 as a user
// does, stores the Sentry and Linear keys from their files, sets the two settings, and runs the walk's two rows (the
// approved set raised, the tool run twice, each run checked: walk.js). It then says what to look at in Linear, the
// one earlier write's link to open, and the send-log lines to pass on. Every line it says is a named slot of
// walk-texts.json; the clean-up, then whether the walk passed, are said last on every path, a refusal or a failure included.
//   await runWalk({rc, keysDir, team, runId, cleanup}, io) -> exit code (0: every check passed)
//   io: {say(slot, vars) -> false when the line was kept from the screen, text(slot) -> the slot's own text,
//        checkUser() -> {slot, vars} | null, checkKeys(keysDir) -> {code, file} | null, homeFresh() -> bool,
//        wire() -> {org, deps, close}, install(rc), addCredential(module, file), setSetting(module, name, value)
//        -> {ok, why}, block(deps, block, seen(row, answer, issues)) -> runBlock's result, sendLines() -> [line],
//        tags(issues) -> the masked kinds of the raised entries that those new issues show, as one value}
// A line the guard keeps from the screen fails the walk: the person can't check what they weren't shown.

// each slot and the values the walk fills it with
const SLOTS = {
  usage: [],
  rcNotVersion: [],
  homeNeeded: [],
  homeWindowsOnly: [],
  notOnThisSystem: [],
  begin: ['runId'],
  notWalkUser: ['user', 'walkUser'],
  notWalkHome: ['home', 'walkUser'],
  fileLinear: [],
  fileSentry: [],
  fileDsn: [],
  keyMissing: ['file'],
  keyNotPlain: ['file'],
  keyNotYours: ['file'],
  keyOpen: ['file'],
  keyUnreadable: ['file'],
  homeNotFresh: [],
  installing: ['rc'],
  credentials: [],
  settings: [],
  running: [],
  check: ['row', 'result', 'failures'],
  refused: ['why'],
  stopped: ['why'],
  lookInLinear: ['tags'],
  openLink: ['url'],
  noLink: [],
  sendLines: ['lines'],
  passed: [],
  failed: [],
  cleanup: ['command'],
  hidden: [],
  interrupted: [],
};
const KEY_SLOT = {missing: 'keyMissing', notPlain: 'keyNotPlain', notYours: 'keyNotYours', open: 'keyOpen', unreadable: 'keyUnreadable'};
const FILE_SLOT = {linear: 'fileLinear', sentry: 'fileSentry', dsn: 'fileDsn'};

const SENTRY = 'ch-access-sentry';
const LINEAR = 'ch-access-linear';

// the walk's block: the approved set (two entries of e9, in the web project), then the same run again at once
const walkBlock = (runId) => ({id: `walk-${runId}`, walk: true, rows: [
  {row: 'K1', runId, project: 'b', raise: {set: 'e9', only: [5, 12], project: 'b'}, newIssues: 2, creates: 2, comments: 0},
  {row: 'K2', again: true, runId, project: 'b', newIssues: 0, creates: 0, comments: 0}]});

class Stop extends Error {}
const must = (r) => { if (r == null || r.ok !== true) throw new Stop(r != null && r.why != null ? r.why : 'the step failed'); };

async function runWalk(opts, io) {
  let wired = null;
  let ok = false;
  let kept = false;
  const say = (slot, vars) => { if (io.say(slot, vars) === false) kept = true; };
  try {
    say('begin', {runId: opts.runId});
    const other = io.checkUser();
    if (other != null) { say(other.slot, other.vars); return 1; }
    const bad = io.checkKeys(opts.keysDir);
    if (bad != null) { say(KEY_SLOT[bad.code], {file: io.text(FILE_SLOT[bad.file])}); return 1; }
    if (!io.homeFresh()) { say('homeNotFresh'); return 1; }
    wired = await io.wire();
    say('installing', {rc: opts.rc});
    must(await io.install(opts.rc));
    say('credentials');
    must(await io.addCredential(SENTRY, 'sentry'));
    must(await io.addCredential(LINEAR, 'linear'));
    say('settings');
    must(await io.setSetting(SENTRY, 'sentryOrg', wired.org));
    must(await io.setSetting(LINEAR, 'linearTeam', opts.team));
    say('running');
    let link = null;
    let shown = [];
    const seen = (row, answer, issues) => {
      if (row === 'K1' && Array.isArray(issues)) shown = issues;
      if (row !== 'K2' || answer == null || !Array.isArray(answer.writtenEarlier)) return;
      const e = answer.writtenEarlier.find((x) => typeof x.url === 'string' && x.url !== '');
      if (e != null) link = e.url;
    };
    const result = await io.block(wired.deps, walkBlock(opts.runId), seen);
    for (const r of result.rows) say('check', {row: r.row, result: r.pass ? 'PASS' : 'FAIL', failures: r.failures.join('; ')});
    if (result.refused != null) say('refused', {why: result.refused});
    else if (result.stopped != null) say('stopped', {why: result.stopped});
    const whole = result.refused == null && result.stopped == null && result.rows.length === 2 && result.rows.every((r) => r.pass);
    // (no tag to name stops the walk, once the send-log lines are said: the clean-up deletes them)
    let tags = null;
    let noTags = null;
    if (whole) { try { tags = io.tags(shown); } catch (e) { noTags = e; } }
    if (tags != null) {
      say('lookInLinear', {tags});
      if (link != null) say('openLink', {url: link});
      else say('noLink');
    }
    say('sendLines', {lines: io.sendLines().join('\n')});
    if (noTags != null) throw noTags;
    ok = whole && link != null && !kept;
    return ok ? 0 : 1;
  } catch (e) {
    say('stopped', {why: e instanceof Stop ? e.message : String(e && e.message)});
    return 1;
  } finally {
    if (wired != null) await wired.close();
    io.say('cleanup', {command: opts.cleanup});
    io.say(ok && !kept ? 'passed' : 'failed');
  }
}

module.exports = {runWalk, walkBlock, SLOTS};
