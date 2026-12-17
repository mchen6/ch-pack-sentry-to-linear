'use strict';
// The live deps' pieces: the send log's line, appended before every send; the workspace's total; the
// wait for Sentry to list what was raised; E9's search of the team for the raw values; E12's other issue; E11's
// refused calls. Each read takes call(tool, args) -> {isError, json, structured} from the driver's own clients.
const fs = require('node:fs');
const path = require('node:path');
const {total} = require('./count');
const {quoted, wholeTexts} = require('./readback');

const SENTRY_ISSUES = require(path.join(path.dirname(require.resolve('@countinghouse/ch-access-sentry/package.json', {paths: [path.join(__dirname, '..', '..')]})), 'lib', 'issues.js'));
const LIMIT = 250;
const SEEN_LIMIT = 25;

const pageOf = (a, key) => {
  if (a.isError !== false) throw new Error(`a ${key} list was refused or not read`);
  const body = (a.json || []).find((j) => j != null && typeof j === 'object' && Array.isArray(j[key]));
  if (body == null) throw new Error(`the answer holds no ${key} list`);
  if (body.hasNextPage !== false) throw new Error(`a ${key} list runs to more than one page`);
  return body[key];
};

// the send log's row: | date | time | session | target | count | run id | what for | workspace total |
function appendLine(file, line, {session, timeZone, now}) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'})
    .formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  const row = `| ${parts.month}-${parts.day} | ${parts.hour}:${parts.minute} | ${session} | ${line.target} | ${line.count} | ${line.runId} | ${line.whatFor} | ${line.total} |\n`;
  const fd = fs.openSync(file, 'a', 0o600);
  try { fs.writeSync(fd, row); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

async function workspaceTotal(call) {
  const teams = pageOf(await call('list_teams', {limit: LIMIT}), 'teams');
  const answers = [];
  for (const t of teams) answers.push(await call('list_issues', {team: t.id, includeArchived: true, limit: LIMIT}));
  return total(answers);
}

// the first line of each raised message that has a line break: all of it an issue's title shows
const firstLines = (entries) => entries.map((e) => e.spec.message).filter((m) => typeof m === 'string' && /[\r\n]/.test(m)).map((m) => m.split(/[\r\n]/)[0].trim());

// whether a raised title can lose the marker, which ends its message: the message has a line break, or the title with
// the marker is longer than the report shows of Sentry's title (ch-step-issue-report's 80 characters)
const TITLE_SHOWN = 80;
const losesMarker = (entries, marker) => entries.some(({spec}) => typeof spec.message === 'string'
  && (/[\r\n]/.test(spec.message) || `${spec.type != null ? `${spec.type}: ` : ''}${spec.message} [${marker}]`.length > TITLE_SHOWN));

// how many of the run's issues Sentry lists among the project's unresolved ones over a day, last seen in the raise's
// second (Sentry gives whole seconds) or later. The run's: its marker in the title, `[marker]` as the fixture app writes
// it; a title Sentry has cut may have lost it, so it counts by its time alone; and a message with a line break has the
// marker on its last line, so its title is told by its first (`lines`, from firstLines)
async function seenSince(call, {org, project, since, marker, lines = []}) {
  const a = await call('search_issues', {organizationSlug: org, regionUrl: SENTRY_ISSUES.REGION_URL, query: SENTRY_ISSUES.queryOf([project], 1),
    limit: SEEN_LIMIT, sort: 'date', period: SENTRY_ISSUES.periodOf(1)});
  if (a.isError !== false || a.structured == null || !Array.isArray(a.structured.issues)) throw new Error('Sentry\'s search was refused or not read');
  const from = Math.floor(Date.parse(since) / 1000) * 1000;
  const ours = (title) => typeof title === 'string' && (title.includes(`[${marker}]`) || /(?:\.\.\.|\u2026)$/.test(title)
    || lines.some((l) => title === l || title.endsWith(`: ${l}`)));
  return a.structured.issues.filter((i) => Date.parse(i.lastSeen) >= from && ours(i.title)).length;
}

// the walk's raised errors, by short id: Sentry's search for the run's marker over the project's day (the marker is in the
// events' message even when a title is cut), last seen in the raise's second or later; an issue whose events don't hold
// the marker is never among them, whatever its title
async function markedIdsSince(call, {org, project, since, marker}) {
  const a = await call('search_issues', {organizationSlug: org, regionUrl: SENTRY_ISSUES.REGION_URL, query: `${SENTRY_ISSUES.queryOf([project], 1)} ${marker}`,
    limit: SEEN_LIMIT, sort: 'date', period: SENTRY_ISSUES.periodOf(1)});
  if (a.isError !== false || a.structured == null || !Array.isArray(a.structured.issues)) throw new Error('Sentry\'s search was refused or not read');
  const from = Math.floor(Date.parse(since) / 1000) * 1000;
  return a.structured.issues.filter((i) => Date.parse(i.lastSeen) >= from && typeof i.shortId === 'string').map((i) => i.shortId);
}

// E9: what Sentry returns for the run's issues in a project (its search for the run's marker over a day), whole
async function markedText(call, {org, project, marker}) {
  const a = await call('search_issues', {organizationSlug: org, regionUrl: SENTRY_ISSUES.REGION_URL, query: `${SENTRY_ISSUES.queryOf([project], 1)} ${marker}`,
    limit: SEEN_LIMIT, sort: 'date', period: SENTRY_ISSUES.periodOf(1)});
  if (a.isError !== false || a.structured == null) throw new Error('Sentry\'s search was refused or not read');
  return JSON.stringify(a.structured);
}

async function waitFor({seen, want, sleep, tries, every}) {
  let n = 0;
  for (let i = 0; i < tries; i++) {
    n = await seen();
    if (n >= want) return;
    if (i < tries - 1) await sleep(every);
  }
  throw new Error(`Sentry listed ${n} of the ${want} raised issues in the time the driver waits`);
}

// E9: the team's issues a search finds holding any raw value, the value itself in the title or the whole description
async function searchHits(call, team, values) {
  const whole = wholeTexts(call);
  let hits = 0;
  for (const v of values) {
    const items = await whole(pageOf(await call('list_issues', {team, query: v, includeArchived: true, limit: LIMIT}), 'issues'));
    hits += items.filter((i) => `${i.title || ''}\n${i.description || ''}`.includes(v)).length;
  }
  return hits;
}

// E12: the team's issues holding the other issue's link (not a longer link it begins), and their comments
async function other(call, team, link) {
  const items = await wholeTexts(call)(pageOf(await call('list_issues', {team, query: quoted(link), includeArchived: true, limit: LIMIT}), 'issues'));
  const holds = new RegExp(`${link.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![A-Za-z0-9-])`);
  const holders = items.filter((i) => typeof i.description === 'string' && holds.test(i.description));
  let comments = 0;
  for (const h of holders) comments += pageOf(await call('list_comments', {issueId: h.id, limit: LIMIT}), 'comments').length;
  return {holders: holders.map((h) => h.id).sort(), comments};
}

// E11: with the team key, a read of one of the other team's issues, its comments, and a comment to it, each expected refused; the
// send log's line before the write
async function refusedCalls(call, id, {log, runId, total: workspace}) {
  const out = {};
  out.get_issue = await call('get_issue', {id});
  out.list_comments = await call('list_comments', {issueId: id, limit: LIMIT});
  log({target: 'linear', count: 1, runId, whatFor: 'E11 refused comment', total: workspace});
  out.save_comment = await call('save_comment', {issueId: id, body: 'refused-write check (pack 2 test)'});
  return out;
}

// the local send log's lines (each appended before its send) not yet in the committed log; no local log is none
function unlogged(localFile, committedFile) {
  let local;
  try { local = fs.readFileSync(localFile, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return 0;
    throw new Error(`the local send log can't be read (${e.code || e.name})`);
  }
  let committed;
  try { committed = fs.readFileSync(committedFile, 'utf8'); } catch (e) { throw new Error(`the committed send log can't be read (${e.code || e.name})`); }
  const have = new Set(committed.split('\n').map((l) => l.trim()));
  return local.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !have.has(l)).length;
}

module.exports = {unlogged, appendLine, workspaceTotal, firstLines, losesMarker, seenSince, markedIdsSince, markedText, waitFor, searchHits, other, refusedCalls};
