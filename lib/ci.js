'use strict';
// The CI part of each issue's entry: what GitHub Actions says of the commit the release of the issue's latest event is
// named after (recentIssues' releaseCommit: exactly 40 lower-case hex), in the repository the GitHub part reads
// (github.js's reposOf: the setting's entry, or the one given). One listRuns call per repository, of the CI_RUNS_LISTED
// most recent runs (newest first), matched here on the whole commit. The part's state is decided from every run for the
// commit among those listed (their conclusions come with the listing); failedJobs is asked only for the
// FAILED_RUNS_READ newest that failed:
//   failed   a run failed, timed out or failed at startup: how many did (runsFailed), and the first CI_JOBS_SHOWN
//            names, distinct as the draft shows them, of the jobs that failed in the FAILED_RUNS_READ newest of those
//            runs, and how many more of those (none named when no failed job is listed). Every name goes through the
//            cleaning chain first, whole, batched for the run: one it withholds is not listed, and a batch that fails
//            or runs out of time (CLEAN_MS is kept for it after the last call) gives none of its names;
//   unclear  else, a run cancelled, waiting for approval, stale or of a conclusion not known here;
//   running  else, a run not finished (never passed while one is running);
//   passed   else (every run finished as success, neutral or skipped).
// No run for the commit among those listed: one runCommits call per repository and commit tells whether it is a commit
// of the repository at all; notFound if it is (not that no CI ran), notInRepo only on GitHub's definite answer that
// it isn't (COMMIT_NOT_FOUND, status 422), so a version that only looks like a sha is never said to be missing from
// the recent runs, and a commit is never said to be outside a repository whose contents can't be seen. Any
// call that fails, is refused, isn't made before the CI part's cutoff, or answers outside its shape makes the
// issue's CI part unread, never a partial answer. GitHub off or with no repository for the project gives the same
// state, with no call; a release not named by a full commit sha (releaseCommit null) is noCommit, with no call; a
// release that couldn't be read is unread, with no commit.
const {reposOf, limiter, NO_TOKEN, NOT_ALLOWED, RESERVE_MS, AT_ONCE} = require('./github');
const {PH} = require('./batch');
const {plain, CI_RUNS_LISTED, CI_JOBS_SHOWN, CI_JOB_MAX, CI_FAILED_RUNS_READ} = require('./issue-report');

const LIST_RUNS = 'ch-access-github/githubService.listRuns';
const FAILED_JOBS = 'ch-access-github/githubService.failedJobs';
const RUN_COMMITS = 'ch-access-github/githubService.runCommits';
const COMMIT_NOT_FOUND = 'COMMIT_NOT_FOUND';
// the time kept for cleaning the failed jobs' names: the CI part's calls end this much before the write phase's own time,
// so a call that never answers doesn't cost the other issues the names already read
const CLEAN_MS = 3000;
// the most names of one issue in one batch, so that the first batch fits in that time
const NAMES_CLEANED = 200;
// GitHub's status for a commit it definitely doesn't have (422 "No commit found for SHA")
const NO_SUCH_COMMIT = 422;
// the newest failed runs whose jobs are read: one failedJobs call each
const FAILED_RUNS_READ = CI_FAILED_RUNS_READ;
const COMMIT = /^[0-9a-f]{40}$/;
const RUN_COMMIT = COMMIT;
const RUN_ID = /^[1-9]\d{0,15}$/;
const FAILED = new Set(['failure', 'timed_out']);
const STARTUP_FAILURE = 'startup_failure';
const FINISHED_CLEAN = new Set(['success', 'neutral', 'skipped']);

const isObject = (o) => o != null && typeof o === 'object' && !Array.isArray(o);
const outside = () => new Error('answered outside its shape');

// The commit the release of the issue's latest event is named after: recentIssues' releaseCommit, 40 lower-case hex,
// or null when no full sha names it; any other value (none, another shape) throws: the release wasn't read.
function releaseCommit(issue) {
  const c = isObject(issue) ? issue.releaseCommit : undefined;
  if (c === null) return null;
  if (typeof c === 'string' && COMMIT.test(c)) return c;
  throw outside();
}

// listRuns' answer: the runs, each {runId, conclusion, commit}; throws on an answer outside its shape
function runsOf(answer) {
  const out = isObject(answer) ? answer.output : null;
  if (!isObject(out) || !Array.isArray(out.runs)) throw outside();
  return out.runs.map((r) => {
    if (!isObject(r) || typeof r.runId !== 'string' || !RUN_ID.test(r.runId) || typeof r.commit !== 'string' || !RUN_COMMIT.test(r.commit)
      || !(r.conclusion === null || typeof r.conclusion === 'string')) throw outside();
    return {runId: r.runId, conclusion: r.conclusion, commit: r.commit};
  });
}

// failedJobs' answer: its failed jobs' names, in order; throws on an answer outside its shape
function namesOf(answer) {
  const out = isObject(answer) ? answer.output : null;
  if (!isObject(out) || !Array.isArray(out.jobs)) throw outside();
  return out.jobs.map((j) => {
    if (!isObject(j) || typeof j.name !== 'string') throw outside();
    return j.name;
  });
}

// ciPhase(ctx, issues, githubs, {projects, settingValue, given, notAfter, clock, timer, clean, releaseCommit}) -> {states:
// [the CI part of each issue, in order], off, notAllowed, ciRead (a call answered)}. githubs are githubPhase's states, one per issue; the other
// options are githubPhase's. off: a call was refused for want of a GitHub token, though the GitHub part made none that
// would have said so (every issue noFiles, say): every CI part is off, and the caller turns every GitHub part off too,
// with the run's one line that no GitHub token was set. notAllowed: a call was refused because no GitHub key is allowed
// for it; each refused CI part is unread here, and the caller (runWide) decides whether the run is notAllowed.
// clean(names) -> Promise<texts>, one per name: the cleaning chain, which answers its placeholder for a name it withholds.
async function ciPhase(ctx, issues, githubs, {projects, settingValue, given, notAfter, clock, timer, clean, releaseCommit: commitOf = releaseCommit}) {
  if (typeof clean !== 'function') throw new TypeError('ciPhase: clean is a function');
  const repos = reposOf(projects, settingValue, given);
  const cutoff = notAfter - RESERVE_MS - CLEAN_MS;
  const wait = timer(cutoff);
  const late = wait.reached.then(() => null);
  try {
    const ci = await statesOf(ctx, issues, githubs, {repos, cutoff, clock, late, commitOf});
    return {...ci, states: await named(ci.states, clean)};
  } finally {
    wait.cancel();
  }
}

async function statesOf(ctx, issues, githubs, {repos, cutoff, clock, late, commitOf}) {
  const run = limiter(AT_ONCE);
  let off = false;
  let notAllowed = false;
  let ciRead = false;
  const ask = (address, args) => run(async () => {
    if (!(clock() < cutoff)) throw new Error('past the cutoff');
    // (the answer that comes first, the call's or the cutoff's: a later one is never read)
    const got = await Promise.race([ctx.call(address, args).then((value) => ({value}), (error) => ({error})), late]);
    if (got == null) throw new Error('past the cutoff');
    if (got.error !== undefined) {
      if (got.error != null && got.error.code === NO_TOKEN) off = true;
      if (got.error != null && got.error.code === NOT_ALLOWED) notAllowed = true;
      throw got.error;
    }
    ciRead = true;
    return got.value;
  });
  // (one listRuns call per repository, shared by its issues)
  const listed = new Map();
  const runsIn = (repo) => {
    if (!listed.has(repo)) listed.set(repo, ask(LIST_RUNS, {repo, limit: CI_RUNS_LISTED}).then(runsOf));
    return listed.get(repo);
  };
  // (one runCommits call per repository and commit: true when it is a commit of the repository, false only on GitHub's
  // definite no-such-commit answer, COMMIT_NOT_FOUND with status 422; a 404 is also what a repository whose contents
  // the token can't see answers, and the sha-mismatch path carries no status (a branch of that name, say): those, and
  // any other answer or failure, throw, so the CI part is unread and never a false notInRepo)
  const checked = new Map();
  const isCommitOf = (repo, commit) => {
    const key = `${repo} ${commit}`;
    if (!checked.has(key)) {
      checked.set(key, ask(RUN_COMMITS, {repo, commit}).then((a) => {
        if (!isObject(a) || !isObject(a.output) || a.output.commit !== commit) throw outside();
        return true;
      }, (e) => {
        const definite = e != null && e.code === COMMIT_NOT_FOUND && isObject(e.details)
          && e.details.status === NO_SUCH_COMMIT;
        if (definite) return false;
        throw e;
      }));
    }
    return checked.get(key);
  };
  // (one failedJobs call per repository and run, shared by every issue on that run's commit: the same answer for each,
  // a refusal included)
  const jobsRead = new Map();
  const jobsOfRun = (repo, runId) => {
    const key = `${repo} ${runId}`;
    if (!jobsRead.has(key)) jobsRead.set(key, ask(FAILED_JOBS, {repo, runId}).then(namesOf));
    return jobsRead.get(key);
  };

  const one = async (issue, github) => {
    const g = isObject(github) ? github.state : undefined;
    if (g === 'off' || g === 'notAllowed' || g === 'noRepo') return {state: g};
    const where = repos.byProject.get(issue.project);
    const repo = typeof github.repo === 'string' ? github.repo : where != null ? where.repo : null;
    if (repo == null) return {state: 'noCommit'};
    let commit;
    try {
      commit = commitOf(issue);
    } catch {
      // (the release itself couldn't be read: not a release with no commit)
      return {state: 'unread', repo, commit: null};
    }
    if (typeof commit !== 'string' || !COMMIT.test(commit)) return {state: 'noCommit'};
    const head = {repo, commit};
    try {
      // (every run for the commit, newest first as listed)
      const matched = (await runsIn(repo)).filter((r) => r.commit === commit);
      if (matched.length === 0) return {state: (await isCommitOf(repo, commit)) ? 'notFound' : 'notInRepo', ...head};
      const failed = matched.filter((r) => FAILED.has(r.conclusion) || r.conclusion === STARTUP_FAILURE);
      if (failed.length > 0) {
        // (a run that failed at startup ran no job: no call for it)
        const read = failed.slice(0, FAILED_RUNS_READ).filter((r) => FAILED.has(r.conclusion));
        const lists = await Promise.all(read.map((r) => jobsOfRun(repo, r.runId)));
        // (the names as GitHub gave them, for named() alone)
        return {state: 'failed', ...head, given: lists.flat(), runsFailed: failed.length};
      }
      if (matched.some((r) => r.conclusion !== null && !FINISHED_CLEAN.has(r.conclusion))) return {state: 'unclear', ...head};
      if (matched.some((r) => r.conclusion === null)) return {state: 'running', ...head};
      return {state: 'passed', ...head};
    } catch {
      return {state: 'unread', ...head};
    }
  };

  // (an issue that gets a comment on its open Linear match shows no CI line: its calls queue after the others')
  const comment = (i) => isObject(i.linear) && isObject(i.linear.match) && i.linear.match.open === true;
  const order = [...issues.keys()].sort((a, b) => Number(comment(issues[a])) - Number(comment(issues[b])) || a - b);
  const inOrder = await Promise.all(order.map((k) => one(issues[k], githubs[k])));
  const states = [];
  order.forEach((k, at) => { states[k] = inOrder[at]; });
  if (off) return {states: issues.map(() => ({state: 'off'})), off: true, notAllowed, ciRead};
  return {states, off: false, notAllowed, ciRead};
}

// The states with each failed one's names cleaned and shown: whole, before any is compared or cut. A batch holds each
// issue's next NAMES_CLEANED names; another follows only for the issues whose names so far come down to fewer than the
// line lists. No name leaves here as GitHub gave it: a batch that rejects, or answers outside its shape, gives none of
// its names and is the last.
async function named(states, clean) {
  const distinct = states.map((s) => (s.state === 'failed' ? [...new Set(s.given)] : []));
  const taken = distinct.map(() => 0);
  const cleaned = new Map();
  const textsOf = (k) => distinct[k].slice(0, taken[k]).map((n) => cleaned.get(n));
  for (let ok = true; ok;) {
    const next = distinct.map((d, k) => (listed(textsOf(k)).length < CI_JOBS_SHOWN ? d.slice(taken[k], taken[k] + NAMES_CLEANED) : []));
    if (next.every((n) => n.length === 0)) break;
    next.forEach((n, k) => { taken[k] += n.length; });
    const names = [...new Set(next.flat())].filter((n) => !cleaned.has(n));
    if (names.length === 0) continue;
    let texts = null;
    try {
      texts = await clean(names);
    } catch { /* no names */ }
    ok = Array.isArray(texts) && texts.length === names.length && texts.every((t) => typeof t === 'string');
    names.forEach((n, at) => cleaned.set(n, ok ? texts[at] : PH));
  }
  return states.map((s, k) => {
    if (s.state !== 'failed') return s;
    const {given, runsFailed, ...head} = s;
    const texts = textsOf(k);
    const kept = listed(texts);
    // (the further ones, where the line can say so: the other names kept, those with nothing left, those not cleaned)
    const leftOut = texts.filter((t) => shownAs(t) === '').length + distinct[k].length - taken[k];
    return {...head, jobs: kept.slice(0, CI_JOBS_SHOWN), more: kept.length < CI_JOBS_SHOWN ? 0 : kept.length - CI_JOBS_SHOWN + leftOut, runsFailed};
  });
}

// A cleaned name as the draft shows it (made plain and cut, as assemble does); '' for one withheld
const shownAs = (text) => (text === PH ? '' : plain(text, CI_JOB_MAX));

// The cleaned names to list, distinct as the draft shows them; a name withheld, or one nothing is left of, is not listed
function listed(texts) {
  const seen = new Set(['']);
  return texts.filter((t) => {
    const s = shownAs(t);
    return !seen.has(s) && seen.add(s);
  });
}

module.exports = {ciPhase, releaseCommit, LIST_RUNS, FAILED_JOBS, RUN_COMMITS, FAILED_RUNS_READ, CLEAN_MS, NAMES_CLEANED};
