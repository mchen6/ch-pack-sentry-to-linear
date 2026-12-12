'use strict';
// The GitHub part of each issue's entry: which repository each Sentry project's code is in, from the githubRepos
// setting or the githubRepo input; then, for each issue, the newest commit at or before when it was first seen of each
// of the files ch-step-issue-report names (its commitFiles), in the year up to then (its yearBefore), as
// ch-access-github's fileCommits answers. The file each commit is for is the frame's own text, as assemble gets it; the
// path asked is the project's folder, then that text with its source scheme and a leading "./" taken off. A path
// fileCommits wouldn't take is not asked, nor is a file the cleaning chain changed beyond deleting marks (askedAs
// below), and such a file counts as not read: with a file not asked and no commit for the files asked, the issue's
// history is unread; otherwise only the files with commits are listed. A file asked is asked by its own text, before
// the chain. Any call that fails, or isn't made before the run's cutoff, makes the issue's history unread: never a list
// with a file left out. The step's cutoff is the run's less the writes' reserve: no call starts at or past it, a call
// not answered by it is not waited for, and an answer that comes later changes nothing. With no GitHub token, every
// issue's state is off; with no GitHub key allowed for the run's calls and no commit read, every issue's state is
// notAllowed (no token wins over it). A key not allowed after a commit was read leaves each refused issue unread.
const {parseRepos, pathOk, loginOk} = require('./repo-setting');
const {commitFiles, yearBefore, sourcePath} = require('./issue-report');
const {plain} = require('./plain');
const {PH} = require('./batch');

const FILE_COMMITS = 'ch-access-github/githubService.fileCommits';
// the runtime's one answer for a remote whose credential was not set when the part loaded
const NO_TOKEN = 'REMOTE_CREDENTIAL_MISSING';
// the runtime's one answer for a remote whose credential isn't allowed for this module or its destination
const NOT_ALLOWED = 'REMOTE_CREDENTIAL_NOT_ALLOWED';
const MAX_PATH = 512;
const AT_ONCE = 3;
// The time the write phase keeps for itself: no GitHub call starts, and none is waited for, past notAfter less this
// (provisional: set from measured write timings)
const RESERVE_MS = 15000;
const SHA = /^[0-9a-f]{40}$/;
// a commit date as fileCommits gives it: UTC, at most milliseconds
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const isObject = (o) => o != null && typeof o === 'object' && !Array.isArray(o);

// reposOf(projects, settingValue, given) -> {unreadable, byProject: Map(project -> {repo, prefix, source,
// givenNotUsed}), givenUnused}. given ({repo, prefix} or null) is used only for the one project with no entry in the
// setting, when exactly one has none; with every project in the setting it is used for none, and an entry whose
// repository differs from it (letter case aside) says so; with two or more without an entry, the run says so once.
// An unreadable setting is used for nothing, and neither is given.
function reposOf(projects, settingValue, given) {
  const setting = parseRepos(settingValue);
  if (setting.state === 'unreadable') return {unreadable: true, byProject: new Map(), givenUnused: false};
  const entries = setting.state === 'ok' ? setting.entries : new Map();
  const unset = projects.filter((p) => !entries.has(p));
  const byProject = new Map();
  for (const p of projects) {
    const e = entries.get(p);
    if (e != null) {
      const differs = given != null && unset.length === 0 && e.repo.toLowerCase() !== given.repo.toLowerCase();
      byProject.set(p, {repo: e.repo, prefix: e.prefix, source: 'setting', givenNotUsed: differs});
    } else if (given != null && unset.length === 1) {
      byProject.set(p, {repo: given.repo, prefix: given.prefix, source: 'given', givenNotUsed: false});
    }
  }
  return {unreadable: false, byProject, givenUnused: given != null && unset.length >= 2};
}

// the marks plain() deletes when they don't stand between two letters or digits (lib/plain.js)
const MARKS = /[*_~]/g;

// askedAs(raw, final) -> the text to ask GitHub for, or null: a frame's file as Sentry gave it, and the cleaning
// chain's text for it. It is asked by its own text only when the chain's text is plain()'s of it and the two differ in
// marks alone, so a file redact or log-clean changed (or a link plain() removed whole) is never asked, and neither is
// the placeholder of a chain that failed or ran late.
function askedAs(raw, final) {
  if (typeof raw !== 'string' || typeof final !== 'string' || final === PH) return null;
  const own = sourcePath(raw);
  return final === plain(own) && own.replace(MARKS, '') === final.replace(MARKS, '') ? raw : null;
}

// the path asked for a frame's file in the project's folder, or null when fileCommits wouldn't take it
function pathOf(prefix, file) {
  let p = sourcePath(file);
  if (p.startsWith('./')) p = p.slice(2);
  const full = prefix == null ? p : `${prefix}/${p}`;
  return pathOk(full, MAX_PATH) ? full : null;
}

// at most `n` calls at a time, in the order asked
function limiter(n) {
  let running = 0;
  const waiting = [];
  const next = () => {
    if (running >= n || waiting.length === 0) return;
    running++;
    const {fn, resolve, reject} = waiting.shift();
    fn().then(resolve, reject).finally(() => { running--; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { waiting.push({fn, resolve, reject}); next(); });
}

// One file's newest commit from fileCommits' answer: {sha, date, authorLogin} or null for none; throws on an answer
// outside its shape, or a commit outside the window asked or with a login GitHub wouldn't give
function newestOf(answer, {since, until}) {
  const out = isObject(answer) ? answer.output : null;
  if (!isObject(out) || !Array.isArray(out.commits)) throw new Error('fileCommits answered outside its shape');
  if (out.commits.length === 0) return null;
  const c = out.commits[0];
  const t = isObject(c) && typeof c.date === 'string' && DATE.test(c.date) ? Date.parse(c.date) : NaN;
  if (!isObject(c) || !SHA.test(c.sha) || !(t >= Date.parse(since) && t <= Date.parse(until)) || !(c.authorLogin === null || loginOk(c.authorLogin))) {
    throw new Error('fileCommits answered outside its shape');
  }
  return c;
}

// githubPhase(ctx, issues, {projects, settingValue, given, notAfter, clock, timer, kept}) -> {states: [github state of
// each issue, in order], lines: {off, unreadable, givenUnused}, commitsRead (a fileCommits call answered)}. Each issue has its project and its frames as assemble
// gets them; kept(issue) is a Map from each frame file it may ask about, as assemble gets it, to its text before the
// chain (askedAs); timer(t) is {reached, cancel} on the same clock as `clock`.
async function githubPhase(ctx, issues, {projects, settingValue, given, notAfter, clock, timer, kept}) {
  const repos = reposOf(projects, settingValue, given);
  if (repos.unreadable) return {states: issues.map(() => ({state: 'noRepo', why: 'unreadable'})), lines: {off: false, unreadable: true, givenUnused: false}, commitsRead: false};
  const cutoff = notAfter - RESERVE_MS;
  const wait = timer(cutoff);
  const late = wait.reached.then(() => null);
  try {
    return await statesOf(ctx, issues, {repos, cutoff, clock, late, kept});
  } finally {
    wait.cancel();
  }
}

async function statesOf(ctx, issues, {repos, cutoff, clock, late, kept}) {
  const run = limiter(AT_ONCE);
  let off = false;
  let notAllowed = false;
  let commitsRead = false;
  const ask = (args) => run(async () => {
    if (!(clock() < cutoff)) throw new Error('past the cutoff');
    // (the answer that comes first, the call's or the cutoff's: a later one is never read)
    const got = await Promise.race([ctx.call(FILE_COMMITS, args).then((value) => ({value}), (error) => ({error})), late]);
    if (got == null) throw new Error('past the cutoff');
    if (got.error !== undefined) {
      if (got.error != null && got.error.code === NO_TOKEN) off = true;
      if (got.error != null && got.error.code === NOT_ALLOWED) notAllowed = true;
      throw got.error;
    }
    commitsRead = true;
    return got.value;
  });

  // (an issue that gets a comment on its open Linear match shows no GitHub line: its calls queue after the others')
  const comment = (i) => isObject(i.linear) && isObject(i.linear.match) && i.linear.match.open === true;
  const order = [...issues.keys()].sort((a, b) => Number(comment(issues[a])) - Number(comment(issues[b])) || a - b);
  const inOrder = await Promise.all(order.map((k) => issues[k]).map(async (issue) => {
    const where = repos.byProject.get(issue.project);
    if (where == null) return {state: 'noRepo', why: 'unset'};
    const files = commitFiles(issue.frames);
    if (files == null || files.length === 0) return {state: 'noFiles'};
    const head = {repo: where.repo, source: where.source, givenNotUsed: where.givenNotUsed};
    const since = yearBefore(issue.firstSeen);
    const t = Date.parse(issue.firstSeen);
    if (since == null || !Number.isFinite(t)) return {state: 'unread', ...head};
    // (fileCommits takes milliseconds at most: firstSeen's own time, cut to them)
    const until = new Date(t).toISOString();
    const own = kept(issue);
    const asked = files.map((file) => ({file, path: own.has(file) ? pathOf(where.prefix, own.get(file)) : null}));
    const read = await Promise.all(asked.filter((a) => a.path != null).map(async ({file, path}) => {
      try {
        return {file, commit: newestOf(await ask({repo: where.repo, path, since, until}), {since, until})};
      } catch {
        return null;
      }
    }));
    if (read.some((r) => r === null)) return {state: 'unread', ...head};
    const found = read.filter((r) => r.commit != null)
      .map((r) => ({file: r.file, sha: r.commit.sha, date: r.commit.date, by: where.source === 'setting' ? r.commit.authorLogin : null}));
    if (found.length > 0) return {state: 'ok', ...head, files: found};
    // (a file not asked is not read: no commit for the others says nothing of it)
    return asked.some((a) => a.path == null) ? {state: 'unread', ...head} : {state: 'noHistory', ...head};
  }));
  const states = [];
  order.forEach((k, at) => { states[k] = inOrder[at]; });

  if (off) return {states: issues.map(() => ({state: 'off'})), lines: {off: true, unreadable: false, givenUnused: repos.givenUnused}, commitsRead};
  if (notAllowed && !commitsRead) return {states: issues.map(() => ({state: 'notAllowed'})), lines: {off: false, unreadable: false, givenUnused: repos.givenUnused}, commitsRead};
  return {states, lines: {off: false, unreadable: false, givenUnused: repos.givenUnused}, commitsRead};
}

// runWide(github, ci) -> {github, ci}: the run-wide states a CI call alone found, once both phases are done. No token
// on a CI call turns every GitHub part off too (no token wins). No key allowed on a CI call turns both parts notAllowed
// only when no GitHub call answered, for commits or CI: otherwise each refused part stays unread, and what was read is
// shown.
function runWide(github, ci) {
  const every = (state) => github.states.map(() => ({state}));
  if (ci.off) return {github: {...github, states: every('off'), lines: {...github.lines, off: true, unreadable: false}}, ci: ci.states};
  if (ci.notAllowed && !github.commitsRead && !ci.ciRead && !github.lines.off && !github.lines.unreadable) {
    return {github: {...github, states: every('notAllowed')}, ci: every('notAllowed')};
  }
  return {github, ci: ci.states};
}

module.exports = {githubPhase, runWide, reposOf, pathOf, askedAs, limiter, FILE_COMMITS, NO_TOKEN, NOT_ALLOWED, RESERVE_MS, AT_ONCE};
