'use strict';
// What a planned block will write, before anything is raised: each row's errors go through the pack's own read path (the
// cleaning chain, the match, the possible match) on the stand-in, against the team's issues and those the rows before it
// made. Offline: no key, no network, no store, nothing written.
//   await expectRows({org, items, rows}) -> [{row, runId, read, creates, comments, errors: [{title, shortId, action, linear}]}]
//     items: the team's issues as Linear lists them ({id, title, description, statusType, createdAt, updatedAt, ...}), any order
//     rows:  [{row, runId, project, entries: [{project, spec, shortId}]}], entries as the fixture app's setOf gives them;
//            shortId only for an error Sentry already has (its link may be in the team)
//   action: create, createSeenAgain, comment, listed (a closed match), draft (a possible match), notChecked, or notRead (the
//   project holds more errors than a run reads);
//   linear: the issue it goes by, or null. read: how many errors the row's run reads (its project's, a day's).
// Limits: these are the read path's decisions. The write tools' own limits are not applied (20 creates a day in the team, a
// young store's comments, a read-only key); the driver's gates count the creates. And the stand-in's loose search answers
// every issue, Linear's fewer, so a draft told here may be a create.
const {makeStandIn} = require('../stand-in');
const L = require('../linear-answers');
const {readPhase, ADDRESS} = require('../../lib/read');

const LISTED = 500; // what a list gives of a description, Linear's own note included
const NOTE = '… (truncated, use `get_issue` for full description)';
const listed = (i) => (i.description.length > LISTED ? {...i, description: `${i.description.slice(0, LISTED - NOTE.length)}${NOTE}`} : i);
const answer = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
// Sentry's title of an event: its message's first line, after the type; the fixture app ends the message with its marker
const titleOf = ({kind, type, message, marker}) => `${kind === 'message' ? '' : `${type}: `}${`${message} [${marker}]`.split(/[\r\n]/)[0].trim()}`;

function sentryOf(org, errors) {
  const item = (e) => ({shortId: e.shortId, title: titleOf(e.spec), culprit: null, occurrences: 1, usersImpacted: 0, assignedTo: null,
    firstSeen: e.at, lastSeen: e.at, projectSlug: e.project, status: 'unresolved'});
  const details = ({shortId, at, spec}) => ({issue: {shortId, firstSeen: at}, event: {tags: [{key: 'level', value: spec.level}],
    exceptions: spec.frames == null ? [] : [{type: spec.type, value: spec.message,
      stacktrace: {frames: spec.frames.map((f) => ({filename: f.file, function: f.function, lineNo: f.line, inApp: f.inApp !== false}))}}]}});
  return (tool, args) => answer(tool === 'find_organizations' ? {organizations: [{slug: org, regionUrl: 'https://us.sentry.io', webUrl: `https://${org}.sentry.io`}], hasMore: false, nextCursor: null}
    : tool === 'search_issues' ? {issues: errors.map(item)} : details(errors.find((e) => e.shortId === args.issueId)));
}

// a link in quotation marks gives the issues that hold it, anything else every issue, the newest change first
function linearOf(items) {
  const found = (query) => {
    const phrase = /^"(.+)"$/.exec(query);
    return items.filter((i) => phrase == null || `${i.title}\n${i.description}`.includes(phrase[1])).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  };
  return (tool, args) => {
    if (tool === 'get_team') return L.getTeamAnswer();
    if (tool === 'list_issues') return L.listIssuesAnswer(found(args.query || '').map((i) => L.listItem(listed(i))));
    if (tool === 'get_issue') return L.getIssueAnswer(items.find((i) => i.uuid === args.id || i.id === args.id));
    throw new Error(`the read path doesn't call ${tool}`);
  };
}

async function expectRows({org, items, rows}) {
  const team = items.map((i, n) => ({...i, uuid: L.uuidOf(n + 1), teamId: L.TEAM_ID, description: i.description || ''}));
  const errors = [];
  let raised = 0;
  const commented = new Set();
  const made = new Set();
  const out = [];
  for (const row of rows) {
    const at = new Date().toISOString();
    const own = row.entries.map((e) => {
      // (raised before in this block: the same Sentry issue, seen again)
      const before = errors.findIndex((x) => x.project === e.project && (e.shortId != null ? x.shortId === e.shortId
        : e.spec.fingerprint != null && JSON.stringify(x.spec.fingerprint) === JSON.stringify(e.spec.fingerprint)));
      const known = e.shortId || (before === -1 ? `NEW-ERROR-${++raised}` : errors[before].shortId);
      if (before !== -1) errors.splice(before, 1);
      const one = {...e, at, shortId: known};
      errors.push(one);
      return one;
    });
    const s = makeStandIn({sentry: sentryOf(org, errors.filter((e) => e.project === row.project)), linear: linearOf(team), clock: Date.now,
      settings: {'ch-access-sentry': {sentryOrg: org}, 'ch-access-linear': {linearTeam: 'ENG'}}});
    // (the earlier writes are the store's, and there is none here: a row's own errors are told by the match alone)
    const ctx = {...s.ctx, call: async (address, input) => (address === ADDRESS.pending ? {output: {openIntents: [], madeSince: []}} : s.ctx.call(address, input))};
    const {report, decisions} = await readPhase(ctx, {projects: [row.project], days: 1, notAfter: Date.now() + 3600000});
    const r = {row: row.row, runId: row.runId, read: decisions.length, creates: 0, comments: 0, errors: []};
    const actionOf = new Map(decisions.map((d) => [d.shortId, d.action]));
    for (const e of own) {
      const {shortId} = e;
      const action = actionOf.get(shortId) || 'notRead';
      const issue = report.issues.find((i) => i.shortId === shortId);
      const on = issue == null ? null : issue.linear.match != null ? issue.linear.match.id : issue.linear.possibleMatch;
      r.errors.push({title: titleOf(e.spec), shortId: e.shortId.startsWith('NEW-ERROR-') ? null : e.shortId, action, linear: on});
      if (action === 'create' || action === 'createSeenAgain') {
        const id = `NEW-${made.size + 1}`;
        made.add(id);
        team.push({id, uuid: L.uuidOf(1000 + made.size), teamId: L.TEAM_ID, title: issue.draft.title, description: issue.draft.body, statusType: 'backlog',
          createdAt: at, updatedAt: at, archivedAt: null, completedAt: null, canceledAt: null});
        r.creates++;
      } else if (action === 'comment' && !made.has(on) && !commented.has(on)) {
        commented.add(on);
        r.comments++;
      }
    }
    out.push(r);
  }
  return out;
}

module.exports = {expectRows};
