'use strict';
// The look tool's answer, from the read phase alone (lib/read.js): for each issue the report holds, whether it is filed
// in Linear (from the definite match or the possible one), who could look at it (Sentry's assignee, and the last commit
// to each of its stack's first files, as the report's GitHub part has them), and whether this machine's records hold a
// write for it not known to have finished. Issues the read phase couldn't decide are listed with why. Pure: it reads
// what readPhase returned and writes nothing anywhere. It never requires lib/write.js, nor anything only that requires.
const T = require('./lookup-texts');

const isObject = (o) => o != null && typeof o === 'object' && !Array.isArray(o);
// an at sign in any form (the commercial at, its full-width and small forms): a name holding one is never shown
const AT = /[@\uff20\ufe6b]/;

// the report's GitHub part -> the commits it names, and why nobody, when it names none
function commitsOf(github) {
  if (!isObject(github)) return {commits: [], nobody: 'unread'};
  if (github.state === 'ok') {
    return {commits: (Array.isArray(github.files) ? github.files : []).map((f) => ({file: f.file, sha: f.sha, date: f.date, by: f.by, named: f.named})), nobody: null};
  }
  if (github.state === 'noRepo') return {commits: [], nobody: github.why === 'unreadable' ? 'unreadable' : 'unset'};
  return {commits: [], nobody: github.state};
}

// decision (readPhase's) -> filed, or null when it couldn't be decided
function filedOf(d) {
  if (d == null) return null;
  if (isObject(d.match)) {
    const open = d.match.kind === 'open';
    return {answer: 'yes', linear: {id: d.match.id, url: d.match.url, open}, ...(d.match.kind === 'seenAgain' ? {seenAgain: true} : {})};
  }
  if (isObject(d.possible)) return {answer: 'possibly', linear: {id: d.possible.id, url: d.possible.url}, by: d.possible.by};
  if (d.action === 'create') return {answer: 'no'};
  return null;
}

// answerOf(read, {projects, days, byId}) -> the look's output (byId: the issues were asked by short id; there is then no
// window to say)
function answerOf(read, {projects, days, byId = false}) {
  const {sentry, report, decisions, pending} = read;
  const named = read.assigneesNamed instanceof Set ? read.assigneesNamed : new Set();
  const org = sentry.org;
  const decisionOf = new Map(decisions.map((d) => [d.shortId, d]));
  // (Sentry's status for each issue, as its part gave it: by id, any; by projects, none is given)
  const statusOf = new Map((Array.isArray(sentry.issues) ? sentry.issues : []).filter(isObject).map((i) => [i.shortId, typeof i.status === 'string' ? i.status : null]));
  // (pending's answer, as the call gives it: {output: {openIntents, madeSince}}, or {output: {unread}} when the store
  // couldn't be read; a write is said unfinished only from the records of this org's issues)
  const records = isObject(pending) && isObject(pending.output) ? pending.output : null;
  const openKeys = records != null && Array.isArray(records.openIntents) ? new Set(records.openIntents.filter(isObject).map((i) => i.key)) : null;
  const projectOf = new Map((Array.isArray(sentry.issues) ? sentry.issues : []).filter(isObject).map((i) => [i.shortId, typeof i.project === 'string' ? i.project : null]));
  const issues = [];
  const rows = [];
  for (const i of report.issues) {
    const filed = filedOf(decisionOf.get(i.shortId));
    if (filed == null) continue;
    const {commits, nobody} = commitsOf(i.github);
    const assignee = isObject(i.owner) && typeof i.owner.assignedTo === 'string' && !AT.test(i.owner.assignedTo) ? i.owner.assignedTo : null;
    // (Sentry named one, and the report shows none: withheld by the cleaning, by the report's own rule, or by Sentry's part)
    const assigneeWithheld = assignee == null && named.has(i.shortId);
    const who = {sentryAssignee: assignee, assigneeWithheld, commits, nobody: assignee == null && !assigneeWithheld && commits.length === 0 ? nobody : null};
    const unfinished = openKeys != null && openKeys.has(`${org}/${i.shortId}`);
    const status = statusOf.has(i.shortId) ? statusOf.get(i.shortId) : null;
    issues.push({shortId: i.shortId, link: i.link, title: i.title, level: i.level, status, firstSeen: i.firstSeen, lastSeen: i.lastSeen, filed, who,
      writeNotFinished: unfinished});
    rows.push({shortId: i.shortId, filed, status, who, unfinished, project: projectOf.get(i.shortId)});
  }
  // the same nobody, in the same words, for every issue that has one, and more than one: said once, after the issues
  const withNobody = rows.filter((r) => T.whoText(r.who, {project: r.project}).some((s) => s.startsWith('Nobody found: ')));
  const reasons = new Set(withNobody.map((r) => T.nobodyReason(r.who.nobody, r.project)));
  // (only when each has its project to name: the words without one are for a single issue)
  const once = withNobody.length > 1 && reasons.size === 1 && withNobody.every((r) => typeof r.project === 'string');
  const lines = rows.map((r) => {
    const said = T.statusText(r.status);
    return [T.filedText(r.shortId, r.filed), ...(said != null ? [said] : []), ...T.whoText(r.who, {project: r.project, sayNobody: !once}), ...(r.unfinished ? [T.PENDING] : [])].join(' ');
  });
  if (once) lines.push(T.nobodyOnceText(withNobody.map((r) => r.shortId), [...reasons][0]));
  const couldntTell = decisions.filter((d) => d.action === 'notChecked' && d.undecided != null).map((d) => ({shortId: d.shortId, why: d.undecided}));
  for (const c of couldntTell) lines.push(c.why === 'late' ? T.notCheckedText(c.shortId, T.TIME_RAN_OUT) : T.couldntTellText(c.shortId, c.why));
  const coverage = isObject(report.coverage) ? report.coverage : null;
  // every other issue not checked, in its part's words (Sentry's, or the report's), each once
  const told = new Set(couldntTell.map((c) => c.shortId));
  for (const n of coverage != null && Array.isArray(coverage.notChecked) ? coverage.notChecked : []) {
    if (isObject(n) && typeof n.shortId === 'string' && typeof n.what === 'string' && !told.has(n.shortId)) {
      told.add(n.shortId);
      lines.push(T.notCheckedText(n.shortId, n.what));
    } else if (isObject(n) && n.shortId === null && typeof n.what === 'string') {
      lines.push(T.unlistedText(n.what));
    }
  }
  const none = !byId && issues.length === 0 && couldntTell.length === 0 && coverage != null && coverage.notChecked.length === 0;
  if (none) lines.push(coverage.deadlineHit === true ? T.NOT_SEARCHED : T.noIssues(projects, days));
  // (only Sentry's own true says the rest weren't read; false, or a search not made, says nothing about completeness;
  // nor is it said after "no issues", when every item Sentry gave was left out)
  const more = sentry.more === true;
  if (more && !none) lines.push(T.MORE);
  return {summary: lines.join(' '), window: byId ? null : report.window, issues, couldntTell, writesUnread: openKeys == null, coverage, more};
}

module.exports = {answerOf, filedOf, commitsOf};
