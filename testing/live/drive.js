'use strict';
// The block runner. A block is the rows run together on one day: its gates first (the home's store old
// enough, 24 h 10 min since the last create, the window as the plan expects it, the workspace below its stop with the
// block's creates), then each row in turn: its pre-checks (the window with its creates, its project's read cap with
// its new issues; E11's quiet other team and unused link set), a send-log line before the raise, the raise, the wait for
// Sentry, the reads before the run, a send-log line before the run, the run, the reads after it, the row's check, its
// creates recorded, and a count line. A dry run makes the reads and the gates and sends nothing: it answers the lines
// a live run would log. Every read and send comes in deps, so nothing here holds a key, an account or an id.
//
//   block: {id, warmUp | walk (each runs only in a fresh home), expectedInWindow, rows: [row]}
//   row:   {row: 'E1', runId, project, raise: {set, ...} | null, events, newIssues, creates, comments,
//           seeds: {seed} | {cancelled, archived}, again: true (E6: the row before, run again at once, no raise),
//           linkSet (E11), otherLink (E12)}
//   deps:  {now, team, markerOf (row -> the marker its raise puts in the titles), storeAge, record: {load, save}, reads: {windowCreates, workspace, unresolved, marked, issueState,
//           otherTeamListing, refused, sentryText, searchHits, other}, secrets (row -> {secrets} | {refused}), raise, waitIngest, run, log, dry,
//           seen (optional: (row name, answer, its run's issues as Linear shows them) after each row's check)}
// -> {rows: [{row, pass, failures, counts}], planned (a dry run), refused | stopped (why the block ended early)}
const G = require('./gates');
const {ROWS} = require('./rows');
const {WALK} = require('./walk');

const CHECKS = {...ROWS, ...WALK};
// the rows whose check reads the raw secret values and what Sentry returned
const READS_SECRETS = new Set(['E9', 'K1']);
const {noteCreates, useSet, lastCreateAt} = require('./record');

const eventsOf = (row) => (row.events != null ? row.events : row.newIssues);
// the creates a run made or may have made: written, its outcome not known, or put by Linear in another team
const createsOf = (a) => [...a.written.filter((w) => w.kind === 'create'), ...a.mayHaveBeenMade.filter((m) => m.kind === 'create'),
  ...a.failed.filter((f) => f.kind === 'create' && f.why === 'team')];
const KINDS = ['written', 'writtenEarlier', 'failed', 'drafted', 'mayHaveBeenMade'];
const countsOf = (a) => Object.fromEntries(KINDS.map((k) => [k, Array.isArray(a[k]) ? a[k].length : 0]));

async function blockGates(block, deps, record) {
  const age = deps.storeAge();
  if (block.warmUp) {
    if (age != null) return 'the warm-up runs only on a home with no first time in its store yet';
  } else if (block.walk) {
    if (age != null) return 'the walk runs only in a fresh home, with no first time in its store yet';
    const why = G.walkClear(await deps.reads.openMatches(block.rows[0].project));
    if (why != null) return why;
  } else {
    const why = G.storeOld({age});
    if (why != null) return why;
  }
  const now = deps.now();
  // (a warm-up of W0 rows that plan no create adds none to the window, so it needs no wait after the last create)
  const idle = block.warmUp && block.rows.length > 0 && block.rows.every((r) => r.row === 'W0' && r.creates === 0);
  const start = idle ? null : G.blockStart({lastCreateAt: lastCreateAt(record), now});
  if (start != null) return start;
  const inWindow = await deps.reads.windowCreates();
  if (block.expectedInWindow != null) {
    const why = G.expected({inWindow, expected: block.expectedInWindow});
    if (why != null) return why;
  }
  const total = await deps.reads.workspace();
  if (total.refused != null) return `the workspace's issues couldn't be counted: ${total.refused}`;
  const planned = block.rows.reduce((n, r) => n + (r.row === 'E7' && r.creates == null ? Math.max(0, G.TEAM_CREATES - inWindow) : r.creates || 0), 0);
  return G.workspace({issues: total.issues + planned});
}

// E7, sized when it starts: 21 - k new errors and 20 - k creates (the last one refused by the cap), k the window's count
function sized(row, inWindow) {
  if (row.row !== 'E7') return {row};
  const n = G.TEAM_CREATES + 1 - inWindow;
  if (n < 2) return {why: `the window already holds ${inWindow} creates, so E7 has none to make`};
  return {row: {...row, creates: n - 1, newIssues: n, events: n, raise: {...row.raise, count: n}}};
}

// a row's pre-checks -> {row: the row as it runs} or {why: it may not run}
async function rowGates(given, deps, record, offset) {
  if (given.again) return {row: given};
  const inWindow = await deps.reads.windowCreates() + offset;
  const s = sized(given, inWindow);
  if (s.why != null) return s;
  const why = await rowChecks(s.row, deps, record, inWindow);
  return why != null ? {why} : s;
}

async function rowChecks(row, deps, record, inWindow) {
  if (row.raise != null && !(eventsOf(row) >= 1)) return 'the row raises but names no event';
  if (READS_SECRETS.has(row.row)) {
    const s = deps.secrets(row);
    if (s.refused != null) return s.refused;
  }
  const c = G.creates({inWindow, planned: row.creates});
  if (c != null) return c;
  const unresolved = await deps.reads.unresolved(row.project);
  const r = G.readCap({unresolved: unresolved + row.newIssues});
  if (r != null) return r;
  if (row.linkSet != null) {
    const l = G.linkSet({record, set: row.linkSet});
    if (l != null) return l;
    const q = G.otherTeamQuiet({updatedAt: (await deps.reads.otherTeamListing()).map((i) => i.updatedAt), now: deps.now()});
    if (q != null) return q;
  }
  return null;
}

// what a row's check reads, before or after the run (`made`: the ids of the issues its answer created)
async function state(row, deps, made = []) {
  const seeds = row.seeds || {};
  const s = {marked: await deps.reads.marked(deps.markerOf(row), made), windowCreates: await deps.reads.windowCreates()};
  if (seeds.seed != null) s.seed = await deps.reads.issueState(seeds.seed);
  const named = Object.entries(seeds).filter(([k]) => k !== 'seed');
  if (named.length > 0) {
    s.seeds = {};
    for (const [k, id] of named) s.seeds[k] = await deps.reads.issueState(id);
  }
  if (row.linkSet != null) s.otherTeam = await deps.reads.otherTeamListing();
  if (row.otherLink != null) s.other = await deps.reads.other(row.otherLink);
  return s;
}

const lineOf = (target, count, row, what) => ({target, count, runId: row.runId, whatFor: `${row.row} ${what}`});

async function runRow(row, deps, record, prev) {
  const total = async () => {
    const t = await deps.reads.workspace();
    if (t.refused != null) throw new Error(`the workspace's issues couldn't be counted: ${t.refused}`);
    return t.issues;
  };
  let k = null;
  // (whether a title this row raised can lose the marker: only then does its answer tell which issues are its own)
  let lost = false;
  if (!row.again) {
    k = await deps.reads.windowCreates();
    if (row.linkSet != null) { useSet(record, row.linkSet, row.runId, new Date(deps.now()).toISOString()); deps.record.save(record); }
    if (row.raise != null) {
      deps.log({...lineOf('sentry', eventsOf(row), row, 'raise'), total: await total()});
      const sent = await deps.raise(row);
      await deps.waitIngest(row, sent);
      lost = sent.lost === true;
    }
  }
  const before = await state(row, deps);
  deps.log({...lineOf('linear', row.creates + (row.comments || 0), row, 'run'), total: await total() + row.creates});
  const answer = await deps.run(row);
  const made = createsOf(answer);
  if (made.length > 0) {
    noteCreates(record, row.runId, made.map(() => new Date(deps.now()).toISOString()));
    deps.record.save(record);
  }
  const after = await state(row, deps, lost ? made.map((m) => m.identifier).filter((id) => typeof id === 'string') : []);
  const ctx = {answer, team: deps.team, seedId: (row.seeds || {}).seed, seeds: row.seeds, before, after, first: prev, k, raised: row.newIssues,
    otherLink: row.otherLink, otherTeamIds: row.otherTeamIds};
  if (READS_SECRETS.has(row.row)) {
    ctx.secrets = deps.secrets(row).secrets;
    ctx.sentryText = await deps.reads.sentryText(row);
    after.searchHits = await deps.reads.searchHits(ctx.secrets);
  }
  if (row.linkSet != null) ctx.refused = await deps.reads.refused(row);
  const failures = CHECKS[row.row].check(ctx);
  deps.log({target: 'count', count: 0, runId: row.runId, whatFor: `after ${row.row}`, total: await total()});
  return {result: {row: row.row, pass: failures.length === 0, failures, counts: countsOf(answer)}, answer, issues: after.marked};
}

async function runBlock(block, deps) {
  const record = deps.record.load();
  const rows = [];
  const refusedAt = await blockGates(block, deps, record);
  if (refusedAt != null) return {rows, refused: refusedAt};
  if (deps.dry) {
    const planned = [];
    let offset = 0;
    for (const given of block.rows) {
      const g = await rowGates(given, deps, record, offset);
      if (g.why != null) return {rows, planned, refused: `${given.row}: ${g.why}`};
      const row = g.row;
      if (!row.again && row.raise != null) planned.push(lineOf('sentry', eventsOf(row), row, 'raise'));
      planned.push(lineOf('linear', row.creates + (row.comments || 0), row, 'run'));
      offset += row.creates;
    }
    return {rows, planned};
  }
  let prev = null;
  for (const given of block.rows) {
    try {
      const g = await rowGates(given, deps, record, 0);
      if (g.why != null) return {rows, refused: `${given.row}: ${g.why}`};
      const {result, answer, issues} = await runRow(g.row, deps, record, prev);
      rows.push(result);
      // (the walk takes the tags it names from its first run's issues, and the link it shows from its second run's answer)
      if (typeof deps.seen === 'function') deps.seen(g.row.row, answer, issues);
      prev = answer;
    } catch (e) {
      return {rows, stopped: `${given.row}: ${e.message}`};
    }
  }
  return {rows};
}

module.exports = {runBlock};
