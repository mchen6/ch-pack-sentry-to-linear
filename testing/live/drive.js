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
//          the walk's rows also: look: true (K0: the look, its raised errors' ids read from Sentry), fileFrom (K1: the row
//          whose look and raised ids give its file, fileOf), afterPass (K1: runs only if the row before passed),
//          gateCreates (K0: the creates the walk's later rows make, gated before its raise)
//   deps:  {now, team, markerOf (row -> the marker its raise puts in the titles), storeAge, record: {load, save}, reads: {windowCreates, workspace, unresolved, marked, issueState,
//           otherTeamListing, refused, sentryText, searchHits, other}, secrets (row -> {secrets} | {refused}), raise, waitIngest, run, log, dry,
//           seen (optional: (row name, answer, its run's issues as Linear shows them) after each row's check)}
//   a row whose check has files: true names its own raised errors in its run's file: the ids Sentry lists for its marker
//   since its raise (reads.raisedIds), exactly as many as it raised and none an earlier row named, else it isn't run;
//   a run given file (those rows, and K1) fails on any write or attempt for an id not named there, comments included,
//   on an open match not named that isn't drafted commentNotNamed, and on a new comment Linear holds on one
//   (reads.openHolders and markedComments, before and after the run)
// -> {rows: [{row, pass, failures, counts} | {row, pass: false, notRun: true, failures: [why]}], planned (a dry run),
//     refused | stopped (why the block ended early)}
const G = require('./gates');
const {ROWS} = require('./rows');
const {WALK} = require('./walk');

const CHECKS = {...ROWS, ...WALK};
// a row given file: the waits after its run before each count of the pack's comments on the open matches it isn't given
// (design constants: Linear lists a new comment a little after it is made)
const SETTLE_MS = 3000;
const RECHECK_MS = 4000;
// the rows whose check reads the raw secret values and what Sentry returned, and the rows whose raise must hold them
const READS_SECRETS = new Set(['E9', 'K1']);
const RAISES_SECRETS = new Set(['E9', 'K0']);
const {noteCreates, useSet, lastCreateAt} = require('./record');
// the most a run's file takes (the filing tool's own input)
const FILE_MAX = require('../../schema.json').reportService.sentry_to_linear.input.properties.file.maxItems;

const eventsOf = (row) => (row.events != null ? row.events : row.newIssues);
// the creates a run made or may have made: written, its outcome not known, or put by Linear in another team
// (a look's answer has none of these lists: it creates nothing)
const listOf = (a, k) => (Array.isArray(a[k]) ? a[k] : []);
const createsOf = (a) => [...listOf(a, 'written').filter((w) => w.kind === 'create'), ...listOf(a, 'mayHaveBeenMade').filter((m) => m.kind === 'create'),
  ...listOf(a, 'failed').filter((f) => f.kind === 'create' && f.why === 'team')];

// K1's file: the ids the look said not filed that Sentry lists as the run's raised errors, and only when they are exactly
// the number raised: an issue the walk didn't raise is never named. -> {file} | {why}
function fileOf(look, raisedIds, want) {
  if (look == null || !Array.isArray(look.issues)) return {why: 'there is no look to take the ids from'};
  const raised = Array.isArray(raisedIds) ? raisedIds : [];
  if (raised.length !== want) return {why: `Sentry lists ${raised.length} of the ${want} errors raised`};
  const file = look.issues.filter((i) => i != null && i.filed != null && i.filed.answer === 'no' && raised.includes(i.shortId)).map((i) => i.shortId);
  if (file.length !== want) return {why: `the look lists ${file.length} of the ${want} errors raised as not filed`};
  return {file};
}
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
// (its file names all 21 - k, so no more than one run's file takes: E7 runs only when the window holds 11 or more)
function sized(row, inWindow) {
  if (row.row !== 'E7') return {row};
  const n = G.TEAM_CREATES + 1 - inWindow;
  if (n < 2) return {why: `the window holds ${inWindow} creates, so E7 has none to make`, notRun: true};
  if (n > FILE_MAX) {
    return {why: `the window holds ${inWindow} creates; E7 needs at least ${G.TEAM_CREATES + 1 - FILE_MAX}, so that its ${n} errors fit one run's ${FILE_MAX}`, notRun: true};
  }
  return {row: {...row, creates: n - 1, newIssues: n, events: n, raise: {...row.raise, count: n}}};
}

// whether a row names its own raised errors in its run's file
const filesOwn = (row) => !row.again && row.raise != null && CHECKS[row.row] != null && CHECKS[row.row].files === true;

// a row's own file: the ids Sentry lists for its marker since its raise, exactly as many as it raised, none named by an
// earlier row of the block -> the ids, or throws a not-run (before the run: no filing call)
function notRunError(why) {
  const e = new Error(`not run: ${why}`);
  e.notRun = why;
  return e;
}
function ownFile(row, ids, namedBy) {
  if (!Array.isArray(ids) || ids.length !== row.newIssues || new Set(ids).size !== ids.length) {
    throw notRunError(`Sentry lists ${Array.isArray(ids) ? ids.length : 0} of the ${row.newIssues} errors raised`);
  }
  for (const id of ids) if (namedBy.has(id)) throw notRunError(`${id} was named by ${namedBy.get(id)} before`);
  return ids;
}

// a row's pre-checks -> {row: the row as it runs} or {why: it may not run, notRun: true when the row is shown not run}
async function rowGates(given, deps, record, offset) {
  if (given.again) return {row: given};
  const inWindow = await deps.reads.windowCreates() + offset;
  const s = sized(given, inWindow);
  if (s.why != null) return s;
  if (filesOwn(s.row) && s.row.newIssues > FILE_MAX) return {why: `it would name ${s.row.newIssues} errors; the filing tool takes at most ${FILE_MAX}`, notRun: true};
  const why = await rowChecks(s.row, deps, record, inWindow);
  return why != null ? {why} : s;
}

async function rowChecks(row, deps, record, inWindow) {
  if (row.raise != null && !(eventsOf(row) >= 1)) return 'the row raises but names no event';
  if (RAISES_SECRETS.has(row.row)) {
    const s = deps.secrets(row);
    if (s.refused != null) return s.refused;
  }
  // (K0 gates the creates of the walk's later rows, which run with no gate of their own, before anything is raised)
  const c = G.creates({inWindow, planned: row.creates + (row.gateCreates || 0)});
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

async function runRow(given, deps, record, prev, namedBy = new Map()) {
  let row = given;
  const total = async () => {
    const t = await deps.reads.workspace();
    if (t.refused != null) throw new Error(`the workspace's issues couldn't be counted: ${t.refused}`);
    return t.issues;
  };
  let k = null;
  // (whether a title this row raised can lose the marker: only then does its answer tell which issues are its own)
  // (an again row's run is on the row before's raise: its lost, carried in by runBlock)
  let lost = row.lost === true;
  let raisedIds = null;
  if (!row.again) {
    k = await deps.reads.windowCreates();
    if (row.linkSet != null) { useSet(record, row.linkSet, row.runId, new Date(deps.now()).toISOString()); deps.record.save(record); }
    if (row.raise != null) {
      deps.log({...lineOf('sentry', eventsOf(row), row, 'raise'), total: await total()});
      const sent = await deps.raise(row);
      await deps.waitIngest(row, sent);
      lost = sent.lost === true;
      if (row.look || filesOwn(row)) raisedIds = await deps.reads.raisedIds(row, sent);
      if (filesOwn(row)) row = {...row, file: ownFile(row, raisedIds, namedBy)};
    }
  }
  const before = await state(row, deps);
  // (a row given file: the pack's comments for each open match it isn't given, as Linear holds them on that match, by
  // its uuid, else its identifier; read again after the run)
  const unnamed = Array.isArray(row.file) ? await unnamedHolders(row, deps) : [];
  for (const h of unnamed) h.before = await countOf(h, deps);
  deps.log({...lineOf('linear', row.creates + (row.comments || 0), row, 'run'), total: await total() + row.creates});
  const answer = await deps.run(row);
  const made = createsOf(answer);
  if (made.length > 0) {
    noteCreates(record, row.runId, made.map(() => new Date(deps.now()).toISOString()));
    deps.record.save(record);
  }
  const after = await state(row, deps, lost ? made.map((m) => m.identifier).filter((id) => typeof id === 'string') : []);
  const ctx = {answer, team: deps.team, seedId: (row.seeds || {}).seed, seeds: row.seeds, before, after, first: prev, k, raised: row.newIssues,
    otherLink: row.otherLink, otherTeamIds: row.otherTeamIds, raisedIds, file: row.file};
  if (READS_SECRETS.has(row.row)) {
    ctx.secrets = deps.secrets(row).secrets;
    ctx.sentryText = await deps.reads.sentryText(row);
    after.searchHits = await deps.reads.searchHits(ctx.secrets);
  }
  if (row.linkSet != null) ctx.refused = await deps.reads.refused(row);
  const failures = CHECKS[row.row].check(ctx);
  if (filesOwn(row)) {
    // (its own creates only: an earlier run's open intent, in mayHaveBeenMade from 'earlier', is not this run's)
    for (const m of made.filter((x) => x.from !== 'earlier')) if (!row.file.includes(m.shortId)) failures.push(`the run created ${m.shortId}, which it wasn't given in file`);
    const read = new Set(listOf(answer, 'issues').map((i) => i.shortId));
    for (const id of row.file) if (!read.has(id)) failures.push(`the run didn't read ${id}, which it was given in file`);
  }
  if (Array.isArray(row.file)) failures.push(...unnamedWrites(answer, row.file, filesOwn(row)));
  // (one an earlier run may have commented on is left out: that comment can land during this run)
  const earlierOpen = new Set(listOf(answer, 'mayHaveBeenMade').filter((x) => x.from === 'earlier').map((x) => x.shortId));
  const counted = unnamed.filter((x) => !earlierOpen.has(x.shortId));
  if (counted.length > 0) {
    const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    // (Linear lists a new comment a little after it is made: counted once settled, then again a little later)
    for (const wait of [SETTLE_MS, RECHECK_MS]) {
      await sleep(wait);
      for (const h of counted) h.after = [...(h.after || []), h.before == null ? null : await countOf(h, deps)];
    }
  }
  for (const h of counted) {
    if (h.after.some((n) => n == null)) failures.push(`${h.shortId}, an open match the run wasn't given in file: its comments in Linear couldn't be counted`);
    else if (h.after.some((n) => n > h.before)) failures.push(`${h.shortId}, an open match the run wasn't given in file, has a new comment in Linear`);
    else if (h.after.some((n) => n < h.before)) failures.push(`${h.shortId}, an open match the run wasn't given in file: its comments in Linear went down during the run`);
  }
  deps.log({target: 'count', count: 0, runId: row.runId, whatFor: `after ${row.row}`, total: await total()});
  return {result: {row: row.row, pass: failures.length === 0, failures, counts: countsOf(answer)}, answer, issues: after.marked, raisedIds, lost, file: row.file};
}

async function unnamedHolders(row, deps) {
  return (await deps.reads.openHolders(row.project)).filter((h) => !row.file.includes(h.shortId)).map((h) => ({...h, key: h.uuid || h.id || null}));
}
// -> the count, or null when it couldn't be read (no key, or Linear refused it)
async function countOf(h, deps) {
  if (h.key == null) return null;
  try {
    return await deps.reads.markedComments(h.key, h.shortId);
  } catch {
    return null;
  }
}

// A run given file writes only for the ids named there, comments included (Matt's (c), 12-17): no write or attempt for
// another id, and each open match it read but wasn't given is drafted commentNotNamed, with no call. An earlier run's
// open intent (mayHaveBeenMade from 'earlier') is not this run's, and needs no draft. A create already said by the
// create line (a written one; for a row naming its own errors, also createsOf's) is not said again.
// These are read from the run's own answer; the pack's own comments (the marker's) on each open match not named are
// counted in Linear before and after the run, so a comment the answer leaves out is seen too. Each is counted by its own
// short id, which the pack's comment names in its link, so a Linear issue shared with a named id is counted too. Limits:
// only the answer speaks for an issue that has an open match only after the run's start, one the pre-check's match can't
// decide (a cut list, a text not read whole), and one an earlier run may have commented on. A read of the open matches
// that fails stops the block, as the other reads before a run do.
function unnamedWrites(answer, file, own) {
  const out = [];
  const named = new Set(file);
  const earlier = new Set(listOf(answer, 'mayHaveBeenMade').filter((x) => x.from === 'earlier').map((x) => x.shortId));
  const said = new Set(own ? createsOf(answer) : listOf(answer, 'written').filter((w) => w.kind === 'create'));
  for (const w of listOf(answer, 'written')) if (!said.has(w) && !named.has(w.shortId)) out.push(`the run wrote a ${w.kind} for ${w.shortId}, which it wasn't given in file`);
  for (const k of ['failed', 'mayHaveBeenMade']) {
    for (const x of listOf(answer, k)) if (!said.has(x) && x.from !== 'earlier' && !named.has(x.shortId)) out.push(`the run tried a ${x.kind} for ${x.shortId}, which it wasn't given in file`);
  }
  const drafted = new Set(listOf(answer, 'drafted').filter((d) => d.why === 'commentNotNamed').map((d) => d.shortId));
  for (const i of listOf(answer, 'issues')) {
    const open = i.linear != null && i.linear.match != null && i.linear.match.open === true;
    if (open && !named.has(i.shortId) && !earlier.has(i.shortId) && !drafted.has(i.shortId)) out.push(`${i.shortId}, an open match the run wasn't given in file, has no commentNotNamed draft`);
  }
  return out;
}

const notRunOf = (row, why) => ({row: row.row, pass: false, notRun: true, failures: [why]});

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
      if (g.notRun) return {rows: [...rows, notRunOf(given, g.why)], planned, stopped: `${given.row}: not run: ${g.why}`};
      if (g.why != null) return {rows, planned, refused: `${given.row}: ${g.why}`};
      const row = g.row;
      if (!row.again && row.raise != null) planned.push(lineOf('sentry', eventsOf(row), row, 'raise'));
      planned.push(lineOf('linear', row.creates + (row.comments || 0), row, 'run'));
      offset += row.creates;
    }
    return {rows, planned};
  }
  let prev = null;
  // (each id a row named, and the row: no later row names it)
  const namedBy = new Map();
  let prevRaised = null;
  let prevLost = false;
  for (const given of block.rows) {
    try {
      // (K1 files only after a passing K0, and only the errors K0 raised: else the walk ends before any filing call)
      if (given.afterPass && !(rows.length > 0 && rows[rows.length - 1].pass)) {
        return {rows, stopped: `${given.row}: not run: ${rows.length > 0 ? rows[rows.length - 1].row : 'no row before it'} failed`};
      }
      let ready = given;
      if (given.fileFrom != null) {
        const f = fileOf(prev, prevRaised, given.newIssues);
        if (f.why != null) return {rows, stopped: `${given.row}: not run: ${f.why}`};
        ready = {...given, file: f.file, lost: prevLost};
      }
      const g = await rowGates(ready, deps, record, 0);
      // (a row not run is in the rows as not passed: the block is never all green with it)
      if (g.notRun) return {rows: [...rows, notRunOf(given, g.why)], stopped: `${given.row}: not run: ${g.why}`};
      if (g.why != null) return {rows, refused: `${given.row}: ${g.why}`};
      const {result, answer, issues, raisedIds, lost, file} = await runRow(g.row, deps, record, prev, namedBy);
      rows.push(result);
      if (Array.isArray(file)) for (const id of file) if (!namedBy.has(id)) namedBy.set(id, given.row);
      // (the walk takes the tags it names from its first run's issues, and the link it shows from its second run's answer)
      if (typeof deps.seen === 'function') deps.seen(g.row.row, answer, issues);
      prev = answer;
      prevRaised = raisedIds;
      prevLost = lost;
    } catch (e) {
      if (e.notRun != null) return {rows: [...rows, notRunOf(given, e.notRun)], stopped: `${given.row}: ${e.message}`};
      return {rows, stopped: `${given.row}: ${e.message}`};
    }
  }
  return {rows};
}

module.exports = {runBlock, fileOf, SETTLE_MS, RECHECK_MS};
