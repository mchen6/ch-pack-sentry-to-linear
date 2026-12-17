'use strict';
// The read path, in the run's order: Sentry's recent issues as ch-access-sentry answers them; the Linear team; a search
// by each issue's exact link (three at a time); each frame's file with its bundler's or app's scheme taken off; every
// free-text field through the cleaning chain in one batch; for an issue with no definite match, a fallback search by
// its short id and one word of the chained title (three at a time), and beside those searches what GitHub has on each
// issue (its files' last commits, then CI); then ch-step-issue-report's assemble on the chain's output. A field Sentry
// left empty stays empty; every other free-text field reaches assemble only as the chain answered it, the placeholder
// included; an assignee only when the chain left it exactly as Sentry gave it. An issue whose match can't be decided is
// left out of the issues and listed as not checked, with the reason why.
const {makeBatch} = require('./batch');
const {partsOf} = require('./parts');
const {plain} = require('./plain');
const {matchOf} = require('./match');
const {queryOf} = require('./fallback');
const {possibleOf, LINEAR_ID} = require('./possible');
const {cutUrl} = require('./linear-link');

const ADDRESS = {
  recentIssues: 'ch-access-sentry/sentryService.recentIssues',
  issuesById: 'ch-access-sentry/sentryService.issuesById',
  team: 'ch-access-linear/linearService.team',
  search: 'ch-access-linear/linearService.search',
  pending: 'ch-access-linear/linearService.pending',
  assemble: 'ch-step-issue-report/issueReportService.assemble'
};
// the free-text fields Sentry gives: per issue its title, culprit and assignee, then each frame's file and function
const ISSUE_TEXT = ['title', 'culprit', 'assignedTo'];
const FRAME_TEXT = ['file', 'function'];
// A frame's source path with its bundler's or app's scheme taken off ('app:///lib/db.js' is 'lib/db.js'), by
// ch-step-issue-report's own sourcePath (lib/issue-report.js, its copy). It runs before the chain, whose plain() would
// otherwise remove the whole path as a link; the path then goes through the chain like any other text. Any other
// scheme stays, and the chain removes it.
const {sourcePath} = require('./issue-report');
const {githubPhase, runWide, askedAs, RESERVE_MS} = require('./github');
const {ciPhase} = require('./ci');
const {untilOn} = require('./clock');
const UNDECIDED = 'whether it matches a Linear issue couldn\'t be decided';
// the team lookup: Linear answered without the team (any answer but the team, an error it gives included), or the
// call failed: Linear couldn't be reached, or turned the key away when connecting (the part doesn't tell the two apart)
const TEAM_NOT_RETURNED = 'Nothing was written. Linear didn\'t return the team in your settings for this key. Check that the setting is the team\'s key (the letters before its issue numbers), not its name, and that the key can reach that team; if both are right, try again later.';
const LINEAR_UNREACHED = 'Nothing was written. Linear couldn\'t be reached, or it didn\'t accept your key, so the team in your settings wasn\'t looked up. Check that your Linear key isn\'t mistyped or revoked. If it\'s right, try again later.';
const AT_ONCE = 3;

const isObject = (o) => o != null && typeof o === 'object' && !Array.isArray(o);

// the free-text fields of the issues, as [holder, key] slots, in the order above
function fieldsOf(issues) {
  const slots = [];
  for (const i of issues) {
    for (const k of ISSUE_TEXT) if (typeof i[k] === 'string') slots.push([i, k]);
    for (const f of Array.isArray(i.frames) ? i.frames : []) {
      for (const k of FRAME_TEXT) if (isObject(f) && typeof f[k] === 'string') slots.push([f, k]);
    }
  }
  return slots;
}

// each frame's file cut to its source path, in place, and the chain's input: the free-text slots, each one's field, and
// beside it the raw text it was cut from (a frame's file as Sentry gave it; any other field is its own raw text), so the
// chain's guard reads the whole text. Each field is a suffix of its raw text: the chain refuses any other pair.
function cutFields(issues) {
  const given = new Map();
  for (const i of issues) {
    for (const f of Array.isArray(i.frames) ? i.frames : []) {
      // (a frame object listed twice is recorded and cut once: its raw text stays the file as given)
      if (isObject(f) && typeof f.file === 'string' && !given.has(f)) {
        given.set(f, f.file);
        f.file = sourcePath(f.file);
      }
    }
  }
  const slots = fieldsOf(issues);
  return {slots, fields: slots.map(([h, k]) => h[k]), rawFields: slots.map(([h, k]) => (k === 'file' && given.has(h) ? given.get(h) : h[k]))};
}

// fn over each item, at most AT_ONCE at a time, the answers in the items' order
async function byThree(items, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const k = next++;
      out[k] = await fn(items[k], k);
    }
  };
  await Promise.all(Array.from({length: Math.min(AT_ONCE, items.length)}, worker));
  return out;
}

// the link of the found item with this id, cut right after the id; null when it isn't in Linear's shape or names
// another issue
function linkIn(list, id) {
  const items = isObject(list) && Array.isArray(list.items) ? list.items : [];
  const item = items.find((x) => isObject(x) && x.id === id);
  return item === undefined ? null : cutUrl(item.url, id);
}

// what the scenario does for an issue, from its definite match (matchOf's kind)
const ACTION = {open: 'comment', seenAgain: 'createSeenAgain', closed: 'listed'};

// readPhase(ctx, {projects, days, notAfter, given}, {clock, timer}) -> {sentry, report, decisions, team, pending,
// cleaned, githubLines}:
// `given` is the githubRepo input's {repo, prefix} or null, `timer(t)` {reached, cancel} on `clock`, and githubLines
// the run's GitHub lines for the summary (githubPhase's, off as well when ciPhase finds no token). `sentry` is recentIssues' answer
// with the chain's texts in place (a frame's file chained with its scheme taken off), `report` assemble's answer,
// `decisions` per issue {shortId, action} with action one of create, comment, createSeenAgain, listed, draft or
// notChecked. Every part call of the chain rejects once `notAfter` has passed by `clock`, which makes every field the
// placeholder; a search past it is not made. (Tests pass a chain here as chainForTests; the handler never does, so the
// real chain runs.)
async function readPhase(ctx, {projects, days, notAfter, given = null, showNames = false, shortIds = null}, {clock = Date.now, timer = (t) => untilOn(clock, t), chainForTests} = {}) {
  // (the issues: a project's most frequent in the window, or, given shortIds (the look's alone), each one asked by id, in
  // any project and status, with no counts; its projects are then the issues' own, and its window from the earliest
  // first-seen to now, which only a draft would say)
  const byId = Array.isArray(shortIds);
  const read = byId ? await ctx.call(ADDRESS.issuesById, {shortIds, notAfter}) : await ctx.call(ADDRESS.recentIssues, {projects, days, notAfter});
  const sentry = structuredClone(read.output);
  if (!isObject(sentry) || !Array.isArray(sentry.issues) || !sentry.issues.every(isObject) || !isObject(sentry.coverage)) {
    throw new Error(`${byId ? 'issuesById' : 'recentIssues'} answered outside its shape`);
  }
  if (byId) {
    const {asked, ...rest} = sentry.coverage;
    sentry.coverage = {issuesListed: asked, ...rest};
    const firsts = sentry.issues.map((i) => i.firstSeen).filter((x) => typeof x === 'string').sort();
    const now = new Date(clock()).toISOString();
    sentry.window = {from: firsts.length > 0 && firsts[0] < now ? firsts[0] : now, to: now};
    projects = [...new Set(sentry.issues.map((i) => i.project).filter((x) => typeof x === 'string'))];
  }
  const t = await ctx.call(ADDRESS.team, {});
  if (!isObject(t) || !isObject(t.output) || t.output.ok !== true) {
    if (isObject(t) && isObject(t.output) && t.output.why === 'linear') throw ctx.error('LINEAR_UNREACHED', LINEAR_UNREACHED);
    throw ctx.error('LINEAR_TEAM_NOT_RETURNED', TEAM_NOT_RETURNED);
  }
  const team = t.output.team;
  // earlier calls' writes for this org and team, as the store records them; a failed read is read as unread by the
  // write phase
  const pending = await ctx.call(ADDRESS.pending, {org: sentry.org, team}).catch(() => null);
  const late = () => !(clock() <= notAfter);
  // (by an issue's link, the part reads the texts Linear cut whole, until the cutoff it is given)
  const search = async (query, until = {}) => {
    if (late()) return {complete: false, why: 'late'};
    const r = await ctx.call(ADDRESS.search, {team, query, ...until});
    return isObject(r) && isObject(r.output) ? r.output : {complete: false, why: 'answer'};
  };

  // the definite match, by the exact link (matchOf throws on a link that isn't Sentry's: not decided)
  // (unread: why, for the look's answer -- the list's own why, 'cut' when a cut item of the team was left undecided in
  // a list read to its end, 'link' when the link couldn't be matched at all)
  const matches = await byThree(sentry.issues, async (i) => {
    const list = await search(i.link, {notAfter});
    try {
      const m = matchOf(list, {link: i.link, team, lastSeen: i.lastSeen});
      const found = isObject(m.match) ? {...m, url: linkIn(list, m.match.id)} : m;
      return m.kind === 'unread' ? {...found, unread: isObject(list) && list.complete === true ? 'cut' : (isObject(list) && typeof list.why === 'string' ? list.why : 'answer')} : found;
    } catch {
      return {kind: 'unread', unread: 'link'};
    }
  });

  // each frame's file as Sentry gave it, to tell which files GitHub may be asked about once the chain has run
  // (keyed by the issue's own frames array, which the chain writes into in place)
  const before = new Map(sentry.issues.filter((i) => Array.isArray(i.frames)).map((i) => [i.frames, i.frames.map((f) => (isObject(f) ? f.file : undefined))]));
  const {slots, fields, rawFields} = cutFields(sentry.issues);
  const chain = (until) => chainForTests || makeBatch({...partsOf(ctx, {notAfter: until, clock}), plain});
  const run = chain(notAfter);
  const {texts, failed} = await run(fields, rawFields);
  if (!Array.isArray(texts) || texts.length !== slots.length || !texts.every((x) => typeof x === 'string')) throw new Error('the chain answered outside its shape');
  // an assignee only when the chain gives back exactly what Sentry gave: what is left of one it changed could pass for a
  // login (an address whose '@' plain() took for a mention's)
  // (the short ids Sentry named an assignee for, before any cleaning, or one recentIssues withheld by its own rule: for
  // the look's answer, an assignee the report then shows none of is there but withheld, never 'nobody')
  const assigneesNamed = new Set(sentry.issues.filter((i) => typeof i.assignedTo === 'string' || i.assigneeWithheld === true).map((i) => i.shortId));
  slots.forEach(([h, k], n) => { h[k] = k === 'assignedTo' && texts[n] !== fields[n] ? null : texts[n]; });

  // the fallback search, after the chain, for each issue with no definite match
  const possiblesRead = () => byThree(sentry.issues, async (i, k) => {
    if (matches[k].kind !== 'none') return null;
    const query = queryOf(i.shortId, i.title);
    if (query == null) return {kind: 'undecided', why: 'noWord'};
    const list = await search(query);
    if (list.complete !== true || !Array.isArray(list.items)) return {kind: 'undecided', why: typeof list.why === 'string' ? list.why : 'answer'};
    const p = possibleOf(list.items, {team, link: i.link, shortId: i.shortId, title: i.title, frame: Array.isArray(i.frames) ? i.frames[0] : null});
    return p.kind === 'possible' ? {...p, url: linkIn(list, p.id)} : p.kind === 'undecided' ? {...p, why: 'possibleId'} : p;
  });

  // the GitHub part of each entry: the file each commit is for is the frame's text as assemble gets it. -> {lines, of:
  // a Map from each issue given to its {frames, github, ci}}
  const githubRead = async (issues, clock) => {
    const settingValue = isObject(ctx.settings) ? ctx.settings.githubRepos : undefined;
    // a file the chain changed by plain()'s marks alone (askedAs) goes to assemble as Sentry gave it, its scheme taken
    // off: assemble makes it plain itself, to the chain's text, and so knows the draft can't name it as it is. GitHub is
    // asked by that text.
    const askable = new Map();
    const entries = issues.map(({issue, linear}) => {
      const raws = before.get(issue.frames) || [];
      // (the entry's own copy of the frames: `sentry` keeps the chain's texts)
      const frames = Array.isArray(issue.frames) ? issue.frames.map((f) => (isObject(f) ? {...f} : f)) : issue.frames;
      const own = new Map();
      (Array.isArray(frames) ? frames : []).forEach((f, k) => {
        const as = isObject(f) ? askedAs(raws[k], f.file) : null;
        if (as === null) return;
        f.file = sourcePath(as);
        if (!own.has(f.file)) own.set(f.file, as);
      });
      askable.set(issue.shortId, own);
      return {...issue, frames, linear};
    });
    const kept = (i) => askable.get(i.shortId) || new Map();
    const github = await githubPhase(ctx, entries, {projects, settingValue, given, notAfter, clock, timer, kept});
    // the CI part of each entry, on the commit its release is named after, in the repository the GitHub part reads; a
    // token found missing only here turns every GitHub part off too, and no key allowed found only here, with no commit
    // read, turns both parts notAllowed, as githubPhase itself answers (runWide)
    // (the failed jobs' names go through the same chain, done before the time the write phase keeps for itself)
    const clean = async (names) => {
      const {texts, failed} = await chain(notAfter - RESERVE_MS)(names);
      // (the chain answers a part's failure, it doesn't throw it: no later batch of names is tried)
      if (failed) throw new Error('the names could not be cleaned');
      return texts;
    };
    const both = runWide(github, await ciPhase(ctx, entries, github.states, {projects, settingValue, given, notAfter, clock, timer, clean}));
    return {lines: both.github.lines, of: new Map(issues.map(({issue}, k) => [issue, {frames: entries[k].frames, github: both.github.states[k], ci: both.ci[k]}]))};
  };

  // both at once, neither waiting for the other: GitHub's calls end before the time the write phase keeps, whatever the
  // searches take. An issue whose match is already known to be undecided isn't asked about; one its search leaves
  // undecided has been, for nothing.
  const definite = matches.map((m) => (ACTION[m.kind] != null && LINEAR_ID.test(m.match.id || '') ? {match: {id: m.match.id, open: m.kind === 'open'}, possibleMatch: null} : null));
  const toAsk = sentry.issues.map((issue, k) => ({issue, linear: definite[k]})).filter(({linear}, k) => linear != null || matches[k].kind === 'none');
  // (a search that throws fails the run: GitHub's calls not yet started are then past their time)
  let over = false;
  const failedRun = (e) => { over = true; throw e; };
  const [possibles, github] = await Promise.all([possiblesRead().catch(failedRun), githubRead(toAsk, () => (over ? Infinity : clock()))]);

  const issues = [];
  const notChecked = [];
  const decisions = sentry.issues.map((i, k) => {
    const m = matches[k];
    const p = possibles[k];
    let linear = null;
    let action = 'notChecked';
    if (definite[k] != null) {
      linear = definite[k];
      action = ACTION[m.kind];
    } else if (m.kind === 'none' && p.kind === 'none') {
      linear = {match: null, possibleMatch: null};
      action = 'create';
    } else if (m.kind === 'none' && p.kind === 'possible') {
      linear = {match: null, possibleMatch: p.id};
      action = 'draft';
    }
    if (linear == null) notChecked.push({shortId: i.shortId, what: UNDECIDED});
    else issues.push({...i, linear, ...github.of.get(i)});
    // (the link the draft names: a closed match's, or a possible match's; and for the look's answer, the definite match,
    // the possible match with the rule that found it, or why neither could be decided)
    return {shortId: i.shortId, action, url: action === 'listed' ? m.url : action === 'draft' ? p.url : null,
      match: definite[k] != null ? {kind: m.kind, id: m.match.id, url: m.url} : null,
      possible: definite[k] == null && p != null && p.kind === 'possible' ? {id: p.id, url: p.url, by: p.by} : null,
      undecided: linear != null ? null : m.kind === 'unread' ? m.unread : m.kind === 'unclear' ? m.why : m.kind === 'none' && p != null ? p.why : 'matchId'};
  });

  const coverage = {...sentry.coverage, notChecked: [...(Array.isArray(sentry.coverage.notChecked) ? sentry.coverage.notChecked : []), ...notChecked]};
  // (showNames: a person's full name as Sentry gives it, made plain and cut, beside a one-word name; only the look sets it)
  const assembled = await ctx.call(ADDRESS.assemble, {org: sentry.org, window: sentry.window, issues, coverage, ...(showNames === true ? {showNames: true} : {})});
  return {sentry, report: assembled.output, decisions, team, pending, cleaned: failed !== true, githubLines: github.lines, assigneesNamed};
}

module.exports = {ADDRESS, UNDECIDED, TEAM_NOT_RETURNED, LINEAR_UNREACHED, readPhase, cutFields};
