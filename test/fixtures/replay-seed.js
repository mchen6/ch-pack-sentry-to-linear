'use strict';
// The seed recording: one run of the scenario's handler on the stand-in, through the installed parts (the write
// tools are ch-access-linear's own actions on a fresh store), with Linear's and Sentry's answers built from the 6.1
// probe shapes and recorded by testing/record.js. Until the E2E runs' recordings exist, CI replays this set, so every
// step of the replay runs on each push. Its answers carry what a live answer carries that the recorder must drop or
// rewrite: createdBy, a comment's author, gitBranchName, tags the part doesn't read, an assignee, a frame's absPath,
// and the org's, workspace's and team's own names.
//   node test/fixtures/replay-seed.js <dir>     writes the set to <dir> (test/fixtures/replay/seed)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeStandIn} = require('../../testing/stand-in');
const {makeRecorder} = require('../../testing/record');
const fakes = require('./write-fakes');
const L = require('../../testing/linear-answers');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');
const clock = require('../../lib/clock');

const LIB = '@countinghouse/ch-access-linear/lib/';
const {makeCreateIssue} = require(`${LIB}create-issue`);
const {makeAddComment} = require(`${LIB}add-comment`);
const {makePending} = require(`${LIB}pending`);
const {makeScopes} = require(`${LIB}write-common`);
const {shippedDeps} = require(`${LIB}write-deps`);
const {openStore} = require(`${LIB}store`);

const PARTS_DIR = path.join(__dirname, 'parts');
// the names a live answer carries, which the recorder renames to the repository's (acme-example, ENG)
const ORG = 'probe-example';
const WORKSPACE = 'probe-ws-example';
const TEAM_KEY = 'PRB';
const T0 = Date.parse('2026-12-01T12:00:00Z');
// (the two new issues named, as the filing tool needs them named to create them)
// (the open match ACME-API-2 named too: a run given ids writes for them alone, comments included -- Matt, 12-17)
const INPUT = {projects: ['acme-api'], window: 7, file: ['ACME-API-1', 'ACME-API-2', 'ACME-API-3']};
const SETTINGS = {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: TEAM_KEY}};
// what no recording may hold: the seed plants each where a live answer would carry one
const PRIVATE = ['Test Person', 'Pat Example', '/home/someone/', 'eng-1-typeerror-boom', 'srv-private-7'];

const sentryResult = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
const linkOf = (shortId) => `https://${ORG}.sentry.io/issues/${shortId}`;
const urlOf = (id) => `https://linear.app/${WORKSPACE}/issue/${id}/fixture`;
const sentryItem = (n, over = {}) => ({shortId: `ACME-API-${n}`, title: `TimeoutError: upstream request ${n} exceeded`, culprit: 'app.handler',
  firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', occurrences: 100 - n, usersImpacted: 1, projectSlug: 'acme-api',
  status: 'unresolved', assignedTo: null, ...over});
const ITEMS = [sentryItem(1, {assignedTo: 'Pat Example'}), sentryItem(2), sentryItem(3)];
// the issue in the team that holds ACME-API-2's link: the run comments on it
const HOLDER = L.listItem({uuid: L.uuidOf(41), id: `${TEAM_KEY}-41`, url: urlOf(`${TEAM_KEY}-41`), title: 'Something else', description: linkOf('ACME-API-2'),
  statusType: 'started', createdAt: '2026-11-20T10:00:00Z'});

function sentry(tool, args) {
  if (tool === 'find_organizations') return sentryResult({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`, name: 'Acme', id: '4500000000000001'}], hasMore: false, nextCursor: null});
  if (tool === 'search_issues') return sentryResult({issues: ITEMS});
  return sentryResult({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z', id: '7000000001', permalink: linkOf(args.issueId)},
    event: {tags: [{key: 'level', value: 'error'}, {key: 'server_name', value: 'srv-private-7'}],
      exceptions: [{type: 'TimeoutError', stacktrace: {frames: [
        {filename: 'src/upstream.js', absPath: '/home/someone/app/src/upstream.js', function: 'fetchUpstream', lineNo: 42, inApp: true, vars: {token: 'x'}},
        {filename: 'node:internal/timers', function: 'listOnTimeout', lineNo: 569, inApp: false}]}}]}});
}

function linear() {
  const made = [];
  return (tool, args) => {
    if (tool === 'get_team') return L.getTeamAnswer({key: TEAM_KEY, displayName: TEAM_KEY});
    if (tool === 'list_issues') {
      if (args.query === undefined) return L.listIssuesAnswer(made);
      return L.listIssuesAnswer(args.query === `"${linkOf('ACME-API-2')}"` ? [HOLDER] : []);
    }
    if (tool === 'get_issue') return args.id === HOLDER.uuid ? L.getIssueAnswer(HOLDER) : new Error('no such issue');
    if (tool === 'list_comments') return L.listCommentsAnswer([]);
    if (tool === 'save_issue') {
      const k = 90 + made.length;
      const it = L.savedIssue({id: `${TEAM_KEY}-${k}`, uuid: L.uuidOf(k), url: urlOf(`${TEAM_KEY}-${k}`), teamId: args.team, title: args.title, description: args.description});
      made.push(L.listItem({...it, attachments: undefined, documents: undefined}));
      return L.text(it);
    }
    if (tool === 'save_comment') return L.saveCommentAnswer({id: L.uuidOf(800 + made.length), body: args.body});
    return new Error(`no route for ${tool}`);
  };
}

// ch-access-linear's actions as its handlers build them, on a store in `dir` and the run's clock
function realActions(dir) {
  const deps = {...shippedDeps({dataDir: dir, clock: () => T0}), scopes: makeScopes()};
  return {createIssue: makeCreateIssue(deps), addComment: makeAddComment(deps), pending: makePending(deps)};
}

// One run of the handler on a stand-in made from `answers` ({linear, sentry}), on a fresh store. -> {output, standIn}
async function runOnce(answers, settings = SETTINGS) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-pack-replay-store-'));
  // a store more than a day old (another org's closed record), so the comment cap can count: a younger one drafts comments
  await (await openStore(dir, {clock: () => T0 - 25 * 3600 * 1000})).withLock(async (tx) => {
    await tx.open('other-example/OPS-1', {kind: 'create', team: L.TEAM_ID, issueId: null});
    await tx.close('other-example/OPS-1', {notMade: 'late'});
  });
  const saved = [sentryClock.now, clock.now];
  sentryClock.now = () => T0;
  clock.now = () => T0;
  try {
    fakes.reset();
    fakes.real = realActions(dir);
    const s = makeStandIn({...answers, clock: () => T0, partsDir: PARTS_DIR, settings});
    const r = await require('../../handlers/reportService/sentry_to_linear')(INPUT, s.ctx);
    return {output: r.output, standIn: s};
  } finally {
    [sentryClock.now, clock.now] = saved;
    fakes.reset();
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

// The seed's free-text check: no text the seed planted as private. (The E2E driver's is the fixture app's own text.)
const seedFreeText = (v) => !PRIVATE.some((p) => v.includes(p));

// Record one seed run into `dir`. -> {files, output, recorder}
async function recordSeed(dir, {secrets = []} = {}) {
  const recorder = makeRecorder({secrets, org: ORG, workspace: WORKSPACE, teamKey: TEAM_KEY, freeText: seedFreeText});
  const {output} = await runOnce({linear: recorder.wrap('linear', linear()), sentry: recorder.wrap('sentry', sentry)});
  const files = recorder.write(dir, {at: T0, input: INPUT, settings: SETTINGS});
  return {files, output, recorder};
}

module.exports = {recordSeed, runOnce, sentry, linear, seedFreeText, PRIVATE, ORG, WORKSPACE, TEAM_KEY, T0, INPUT, SETTINGS};

if (require.main === module) {
  const dir = process.argv[2];
  if (dir == null) { process.stderr.write('usage: node test/fixtures/replay-seed.js <dir>\n'); process.exit(2); }
  recordSeed(dir).then(({files}) => process.stdout.write(`${files.length} files\n`), (e) => { process.stderr.write(`${e.message}\n`); process.exit(1); });
}
