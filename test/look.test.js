'use strict';
// The look tool (reportService.sentry_to_linear_lookup): it reads Sentry, Linear and GitHub as sentry_to_linear's read phase does, and
// never writes. Three guarantees are pinned here:
//   1. on every path below, no write reaches Linear or ch-access-linear: the Linear stand-in fails the test on any tool
//      outside its read list, and no call names a write action;
//   2. the look path never loads the writing part: in a process of its own, after a look call, lib/write.js and what only
//      it requires are not in require.cache; and no file of the pack the look handler loads names a write address;
//   3. its declaration says it only reads (annotations), and its description says it never writes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {makeStandIn} = require('../testing/stand-in');
const sentryClock = require('@countinghouse/ch-access-sentry/lib/clock');
const clock = require('../lib/clock');
const L = require('../testing/linear-answers');

const REPO = path.join(__dirname, '..');
const HANDLER = path.join(REPO, 'handlers', 'reportService', 'sentry_to_linear_lookup.js');
const ORG = 'acme-example';
const T0 = Date.parse('2026-12-01T12:00:00Z');
const TITLE = 'TypeError: cannot read properties of undefined (reading "id")';
const LINK = `https://${ORG}.sentry.io/issues/ACME-API-1`;
const WRITES = ['ch-access-linear/linearService.createIssue', 'ch-access-linear/linearService.addComment'];
// the Linear tools a look may call; any other fails the test, whatever the code does with the refusal
const READS = new Set(['get_team', 'list_issues', 'get_issue', 'list_comments']);

const result = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
const item = {shortId: 'ACME-API-1', title: TITLE, culprit: 'app.handler', firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z',
  occurrences: 3, usersImpacted: 1, projectSlug: 'acme-api', status: 'unresolved', assignedTo: null};
const sentryWith = (over) => (tool, args) => {
  if (tool === 'find_organizations') return result({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null});
  if (tool === 'search_issues') return result({issues: [{...item, ...over}]});
  return result({issue: {shortId: args.issueId, firstSeen: '2026-11-30T10:00:00Z'}, event: {tags: [{key: 'level', value: 'error'}], exceptions: []}});
};
const sentry = sentryWith({});

// Linear, by path: what a search by the link finds, what the fallback search finds, and how the team answers
const PATHS = {
  'not filed': {byLink: [], byWord: []},
  'filed, open': {byLink: [L.listItem({id: 'ENG-7', description: `Sentry issue: ${LINK}`})], byWord: []},
  'filed, closed': {byLink: [L.listItem({id: 'ENG-8', description: `Sentry issue: ${LINK}`, status: 'Canceled', statusType: 'canceled', canceledAt: '2026-11-20T00:00:00.000Z'})], byWord: []},
  'filed, completed and seen again': {byLink: [L.listItem({id: 'ENG-9', description: `Sentry issue: ${LINK}`, status: 'Done', statusType: 'completed', completedAt: '2026-11-01T00:00:00.000Z'})], byWord: []},
  'possibly filed': {byLink: [], byWord: [L.listItem({id: 'ENG-10', title: 'ACME-API-1 TypeError again', description: 'no link here'})]},
  'Linear refuses the search': {byLink: new Error('the search failed'), byWord: []},
  'Linear refuses the team': {team: 'refused'},
  'Linear answers outside its shape': {byLink: 'garbage', byWord: []}
};

function standInFor(p, {late = false, over = null, sentryRoute = null} = {}) {
  const violations = [];
  const linear = (tool, args) => {
    if (!READS.has(tool)) { violations.push(tool); throw new Error(`a look called Linear's ${tool}`); }
    if (tool === 'get_team') return p.team === 'refused' ? {isError: true, content: [{type: 'text', text: 'Forbidden'}]} : L.getTeamAnswer();
    const byLink = typeof args.query === 'string' && args.query.includes(LINK);
    const found = byLink ? p.byLink : p.byWord;
    if (found instanceof Error) throw found;
    if (found === 'garbage') return {content: [{type: 'text', text: 'not json'}]};
    if (found === 'complete-no-items') return {content: [{type: 'text', text: JSON.stringify({issues: null, hasNextPage: false})}]};
    return L.listIssuesAnswer(found || []);
  };
  const s = makeStandIn({sentry: sentryRoute != null ? sentryRoute : over == null ? sentry : sentryWith(over), linear, clock: () => (late ? T0 + 37001 : T0), partsDir: path.join(__dirname, 'fixtures', 'parts'),
    settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
  return {s, violations};
}
const noWrite = (s, violations, label) => {
  assert.deepStrictEqual(violations, [], `${label}: a Linear tool outside the read list`);
  assert.deepStrictEqual(s.writes(), [], `${label}: a save_issue or save_comment`);
  assert.deepStrictEqual(s.calls.filter((c) => WRITES.includes(c.remote)).map((c) => c.remote), [], `${label}: a write action called`);
};

test.before(() => { sentryClock.now = () => T0; clock.now = () => T0; });
test.after(() => { sentryClock.now = () => Date.now(); clock.now = () => Date.now(); });

test('on every path the look reads and never writes: no Linear tool outside the read list, no write action', async () => {
  const look = require(HANDLER);
  for (const [label, p] of Object.entries(PATHS)) {
    const {s, violations} = standInFor(p);
    await look({projects: ['acme-api']}, s.ctx).catch(() => null);
    noWrite(s, violations, label);
    assert.ok(s.calls.some((c) => c.remote === 'sentry' || c.tool === 'search_issues'), `${label}: Sentry was read`);
  }
  // past the run's time limit, and with input it refuses
  const {s, violations} = standInFor(PATHS['not filed'], {late: true});
  await look({projects: ['acme-api']}, s.ctx).catch(() => null);
  noWrite(s, violations, 'late');
  const refused = standInFor(PATHS['not filed']);
  await look({projects: []}, refused.s.ctx).catch(() => null);
  noWrite(refused.s, refused.violations, 'refused input');
});

test('the look path never loads the writing part, and no file it loads names a write address', () => {
  // in a process of its own, so nothing another test loaded counts
  const script = `
    const path = require('node:path');
    const {makeStandIn} = require(${JSON.stringify(path.join(REPO, 'testing', 'stand-in.js'))});
    const L = require(${JSON.stringify(path.join(REPO, 'testing', 'linear-answers.js'))});
    const result = (s) => ({content: [{type: 'text', text: JSON.stringify(s)}], structuredContent: s});
    const sentry = ${sentry.toString()};
    const item = ${JSON.stringify(item)}; const ORG = ${JSON.stringify(ORG)};
    const linear = (tool) => (tool === 'get_team' ? L.getTeamAnswer() : L.listIssuesAnswer([]));
    const s = makeStandIn({sentry, linear, clock: () => Date.now(), partsDir: ${JSON.stringify(path.join(__dirname, 'fixtures', 'parts'))},
      settings: {'ch-access-sentry': {sentryOrg: ORG}, 'ch-access-linear': {linearTeam: 'ENG'}}});
    require(${JSON.stringify(HANDLER)})({projects: ['acme-api']}, s.ctx).catch(() => null).then(() => {
      process.stdout.write(JSON.stringify(Object.keys(require.cache)));
    });`;
  const r = spawnSync(process.execPath, ['-e', script], {encoding: 'utf8', cwd: REPO});
  assert.strictEqual(r.status, 0, r.stderr);
  // (the pack's own shipped code: package.json's files, handlers/ and lib/; the tests' stand-ins are not the pack)
  const loaded = JSON.parse(r.stdout).filter((f) => ['handlers', 'lib'].some((d) => f.startsWith(path.join(REPO, d) + path.sep)));
  const own = (f) => path.relative(REPO, f);
  assert.ok(loaded.some((f) => own(f) === path.join('lib', 'read.js')), 'the look ran the read phase');
  // write.js, and texts.js, which only write.js requires
  for (const f of ['lib/write.js', 'lib/texts.js']) assert.ok(!loaded.some((x) => own(x) === path.normalize(f)), `${f} was loaded`);
  for (const f of loaded) {
    const text = fs.readFileSync(f, 'utf8');
    for (const w of [...WRITES, 'createIssue', 'addComment']) assert.ok(!text.includes(w), `${own(f)} names ${w}`);
  }
});

test('the look tool\'s declaration says it only reads', () => {
  const api = require('../api.json');
  const actions = api.device.serviceList['urn:ch-packs:serviceID:reportService'].actionList;
  const look = actions.find((a) => a.name === 'sentry_to_linear_lookup');
  assert.ok(look != null, 'the action is declared');
  assert.deepStrictEqual(look.annotations, {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true});
  // (business's words, 12-17)
  assert.strictEqual(look.description, 'Read only: never writes to Linear or Sentry. For Sentry issues, given by short id, in any project of the organization and '
    + 'any status, or as the most frequent unresolved issues of 1 to 3 projects in a time window (at most 10), it says whether each is already filed in Linear (yes, possibly or no, with the Linear issue), who '
    + 'could look at it (its assignee in Sentry and who last changed the files in its stack; never who caused it), and any write from this machine for it '
    + 'not known to have finished. To file or comment, use sentry_to_linear with the short ids the user names from this answer in its file input. '
    + 'It files only unresolved issues its own run lists, so give it projects and a window that list them.');
});

// The look's answer, path by path, against its own output schema (compiled as the runtime does)
const Ajv2020 = require('ajv/dist/2020');
const lookOutput = new Ajv2020({allErrors: true, strict: false}).compile(require('../schema.json').reportService.sentry_to_linear_lookup.output);
const answered = async (p, opts) => {
  const {s} = standInFor(p, opts);
  const {output} = await require(HANDLER)({projects: ['acme-api']}, s.ctx);
  assert.ok(lookOutput(output), `outside the output schema: ${JSON.stringify(lookOutput.errors)}`);
  return output;
};

test('filed: yes with the open, closed or seen-again issue, possibly with the rule, or no; each said in one sentence', async () => {
  const cases = [
    ['not filed', {answer: 'no'}, 'ACME-API-1: not filed.'],
    ['filed, open', {answer: 'yes', linear: {id: 'ENG-7', open: true}}, 'ACME-API-1: filed as ENG-7.'],
    ['filed, closed', {answer: 'yes', linear: {id: 'ENG-8', open: false}}, 'ACME-API-1: filed as ENG-8, which is closed.'],
    ['filed, completed and seen again', {answer: 'yes', linear: {id: 'ENG-9', open: false}, seenAgain: true}, 'ACME-API-1: filed as ENG-9, which is done; Sentry has seen the error since.'],
    ['possibly filed', {answer: 'possibly', linear: {id: 'ENG-10'}, by: 'shortId'}, 'ACME-API-1: possibly filed as ENG-10: ENG-10 names this short id but its description has no link to the issue.']
  ];
  for (const [label, filed, sentence] of cases) {
    const output = await answered(PATHS[label]);
    assert.strictEqual(output.issues.length, 1, label);
    const got = output.issues[0].filed;
    const {url, ...linear} = got.linear || {};
    assert.deepStrictEqual(got.linear == null ? got : {...got, linear}, filed, label);
    assert.ok(output.summary.startsWith(sentence), `${label}: ${output.summary}`);
  }
});

test('who: nobody, with why, when neither Sentry nor GitHub names anyone', async () => {
  const output = await answered(PATHS['not filed']);
  assert.deepStrictEqual(output.issues[0].who, {sentryAssignee: null, assigneeWithheld: false, commits: [], nobody: 'unset'});
  assert.ok(output.summary.includes('Nobody found: the githubRepos setting names no repository for acme-api; set it with ch-local\'s `settings set ch-pack-sentry-to-linear.githubRepos` command, in your own terminal; the setting holds every project\'s repository in one value.'), output.summary);
});

test('a search Linear doesn\'t answer leaves the issue untold, with why; nothing is said filed or not', async () => {
  const output = await answered(PATHS['Linear refuses the search']);
  assert.deepStrictEqual(output.issues, []);
  assert.deepStrictEqual(output.couldntTell.map((c) => c.shortId), ['ACME-API-1']);
  assert.ok(output.summary.startsWith('ACME-API-1: couldn\'t tell whether it\'s filed:'), output.summary);
});

// every reason the filing couldn't be told, in business's words (12-17); the second search's list reasons are said as
// the first's
const COULDNT_TELL_WORDS = {
  bound: 'Linear\'s search found more than 1,000 issues and wasn\'t read to its end',
  noCursor: 'Linear\'s search couldn\'t be read past its first page',
  error: 'Linear answered the search with an error',
  answer: 'Linear\'s answer to the search couldn\'t be read',
  linear: 'Linear couldn\'t be reached for the search',
  input: 'the search was refused',
  cut: 'a Linear issue whose text Linear shortened may hold the link, and it couldn\'t be read whole',
  link: 'the issue\'s link couldn\'t be checked',
  createdAt: 'a Linear issue holding the link has no creation time to read',
  tie: 'two Linear issues holding the link were created, or closed, at the same moment',
  closedAt: 'a closed Linear issue holding the link has no closing time to read',
  lastSeen: 'Sentry\'s last-seen time for it couldn\'t be read',
  matchId: 'the Linear issue holding the link has an id that can\'t be named here',
  noWord: 'its title has no word to search Linear by',
  possibleId: 'a Linear issue that may match has an id that can\'t be named here'
};

test('each reason the filing couldn\'t be told has its cleared words, and a run out of time says so', () => {
  const T = require('../lib/lookup-texts');
  for (const [why, words] of Object.entries(COULDNT_TELL_WORDS)) {
    assert.strictEqual(T.couldntTellText('ACME-API-1', why), `ACME-API-1: couldn't tell whether it's filed: ${words}.`, why);
  }
  assert.deepStrictEqual(Object.keys(T.COULDNT_TELL).sort(), Object.keys(COULDNT_TELL_WORDS).sort(), 'no reason without words, none extra');
  assert.strictEqual(T.notCheckedText('ACME-API-1', T.TIME_RAN_OUT), 'ACME-API-1: not checked: the call\'s time ran out.');
});

test('a search Linear refuses is told in those words', async () => {
  const output = await answered(PATHS['Linear refuses the search']);
  assert.deepStrictEqual(output.couldntTell, [{shortId: 'ACME-API-1', why: 'linear'}]);
  assert.ok(output.summary.startsWith(`ACME-API-1: couldn't tell whether it's filed: ${COULDNT_TELL_WORDS.linear}.`), output.summary);
});

test('who and filed are said in business\'s words (12-17)', () => {
  const T = require('../lib/lookup-texts');
  const c = (over) => ({file: 'lib/retry.js', sha: 'a'.repeat(40), date: '2026-12-01T10:00:00Z', by: 'octo-example', named: true, ...over});
  assert.deepStrictEqual(T.whoText({sentryAssignee: 'Pat Example', commits: [c(), c({by: null}), c({named: false}), c({named: false, by: null})], nobody: null}), [
    'Assigned in Sentry to Pat Example.',
    'lib/retry.js last changed by octo-example on 2026-12-01.',
    'lib/retry.js last changed on 2026-12-01, by an author with no GitHub login.',
    'A file whose name can\'t be shown here last changed by octo-example on 2026-12-01.',
    'A file whose name can\'t be shown here last changed on 2026-12-01, by an author with no GitHub login.']);
  assert.deepStrictEqual(T.whoText({sentryAssignee: null, assigneeWithheld: true, commits: [], nobody: 'off'}), ['Sentry\'s assignee for it can\'t be shown here, or couldn\'t be read.']);
  const nobody = {
    off: 'no GitHub token is set up, so no commit was looked up',
    notAllowed: 'GitHub couldn\'t be used for this run\'s calls (no GitHub key is set up for them here, or the one set up is for something else), and no commit was looked up',
    unreadable: 'the githubRepos setting couldn\'t be read',
    noFiles: 'the error\'s stack names no file to look up',
    unread: 'GitHub\'s history couldn\'t be read this time',
    // business's words (12-17): what GitHub found, which is true too of a path that isn't in the repository
    noHistory: 'GitHub found no commit on the default branch to the files checked from its stack (at most its first 3) in the year before the error was first seen'
  };
  assert.deepStrictEqual(Object.keys(T.WHO_NOBODY).sort(), [...Object.keys(nobody), 'unset'].sort());
  for (const [why, words] of Object.entries(nobody)) {
    assert.deepStrictEqual(T.whoText({sentryAssignee: null, commits: [], nobody: why}), [`Nobody found: ${words}.`], why);
  }
  // (said once for several issues: the same words, true on any server -- no key set up here, or one for something else --
  // and of each issue of the run, a call made for it or not)
  assert.strictEqual(T.nobodyOnceText(['ACME-API-1', 'ACME-API-2'], T.nobodyReason('notAllowed')),
    'Nobody found for ACME-API-1 and ACME-API-2: GitHub couldn\'t be used for this run\'s calls (no GitHub key is set up for them here, or the one set up is for something else), and no commit was looked up.');
  // (business's words pending, 12-17: the setting and the project named, never a guess about the key)
  assert.deepStrictEqual(T.whoText({sentryAssignee: null, commits: [], nobody: 'unset'}, {project: 'acme-api'}),
    ['Nobody found: the githubRepos setting names no repository for acme-api; set it with ch-local\'s `settings set ch-pack-sentry-to-linear.githubRepos` command, in your own terminal; the setting holds every project\'s repository in one value.']);
  // (no project to name: Sentry's item for it gave none)
  assert.deepStrictEqual(T.whoText({sentryAssignee: null, commits: [], nobody: 'unset'}), ['Nobody found: no GitHub repository is set for this issue\'s project.']);
  const lin = {id: 'ENG-12', url: null};
  assert.strictEqual(T.filedText('ACME-API-1', {answer: 'possibly', linear: lin, by: 'words'}),
    'ACME-API-1: possibly filed as ENG-12: ENG-12\'s title and the error\'s file or function match, but its description has no link to the issue.');
  assert.strictEqual(T.PENDING, 'A write from this machine for it isn\'t known to have finished.');
  assert.strictEqual(T.noIssues(['acme-api', 'acme-web'], 7), 'No unresolved issues in acme-api, acme-web in the last 7 days.');
});

test('an assignee Sentry names but that can\'t be shown (an address) is said to be there, never as nobody', async () => {
  const shown = await answered(PATHS['not filed'], {over: {assignedTo: 'jdoe'}});
  assert.deepStrictEqual([shown.issues[0].who.sentryAssignee, shown.issues[0].who.assigneeWithheld], ['jdoe', false]);
  assert.ok(shown.summary.includes('Assigned in Sentry to jdoe.'), shown.summary);
  const withheld = await answered(PATHS['not filed'], {over: {assignedTo: 'pat@acme-example.invalid'}});
  assert.deepStrictEqual([withheld.issues[0].who.sentryAssignee, withheld.issues[0].who.assigneeWithheld, withheld.issues[0].who.nobody], [null, true, null]);
  assert.ok(withheld.summary.includes('Sentry\'s assignee for it can\'t be shown here, or couldn\'t be read.'), withheld.summary);
  assert.ok(!withheld.summary.includes('Nobody found'), withheld.summary);
  assert.ok(!/pat|acme-example\.invalid/i.test(JSON.stringify(withheld.issues)) && !/pat@/i.test(withheld.summary), 'no part of the address is in the answer');
  const none = await answered(PATHS['not filed']);
  assert.strictEqual(none.issues[0].who.assigneeWithheld, false);
});

test('with names shown (the look\'s one switch), a full name Sentry gives reaches the report; off, it is withheld', async () => {
  const {readPhase} = require('../lib/read');
  const {s} = standInFor(PATHS['not filed'], {over: {assignedTo: 'Pat Example'}});
  const on = await readPhase(s.ctx, {projects: ['acme-api'], days: 7, notAfter: T0 + 37000, given: null, showNames: true}, {clock: () => T0});
  assert.strictEqual(on.report.issues[0].owner.assignedTo, 'Pat Example');
  const off = await readPhase(standInFor(PATHS['not filed'], {over: {assignedTo: 'Pat Example'}}).s.ctx, {projects: ['acme-api'], days: 7, notAfter: T0 + 37000, given: null}, {clock: () => T0});
  assert.strictEqual(off.report.issues[0].owner.assignedTo, null);
  assert.strictEqual(require(HANDLER).SHOW_NAMES, true, 'the look shows a full name (Matt, 12-17)');
});

test('the look says a full name Sentry gives as its assignee', async () => {
  const output = await answered(PATHS['not filed'], {over: {assignedTo: 'Pat Example'}});
  assert.deepStrictEqual([output.issues[0].who.sentryAssignee, output.issues[0].who.assigneeWithheld], ['Pat Example', false]);
  assert.ok(output.summary.includes('Assigned in Sentry to Pat Example.'), output.summary);
});

test('the look never shows an assignee with an @, in any form, even one that reached its report', () => {
  const {answerOf} = require('../lib/lookup');
  for (const name of ['pat@acme-example.invalid', 'Pat <pat@acme-example.invalid>', 'pat\uff20acme-example.invalid', '@pat']) {
    const report = {window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'}, coverage: {issuesListed: 1, calls: 1, deadlineHit: false, notChecked: []},
      issues: [{shortId: 'ACME-API-1', link: LINK, title: 't', level: 'error', firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z',
        owner: {assignedTo: name}, github: {state: 'off'}}]};
    const out = answerOf({sentry: {org: ORG}, report, decisions: [{shortId: 'ACME-API-1', action: 'create'}], pending: null, assigneesNamed: new Set(['ACME-API-1'])},
      {projects: ['acme-api'], days: 7});
    assert.deepStrictEqual([out.issues[0].who.sentryAssignee, out.issues[0].who.assigneeWithheld], [null, true], name);
    assert.ok(!out.summary.includes(name) && !/[@\uff20]/.test(out.summary), `${name}: ${out.summary}`);
  }
});

// The ids form: Sentry's issues by short id (ch-access-sentry's issuesById), in any project and any status
const detailsOf = (shortId, over = {}) => result({issue: {shortId, project: 'acme-api', status: 'unresolved', title: TITLE, culprit: 'app.handler',
  firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', assignedTo: null, ...over}, event: {tags: [{key: 'level', value: 'error'}], exceptions: []}});
const notFound = () => ({isError: true, content: [{type: 'text', text: JSON.stringify({status: 404, message: 'a stand-in Not Found'})}]});
const byIdSentry = (answers, calls) => (tool, args) => {
  calls.push(tool);
  if (tool === 'find_organizations') return result({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null});
  if (tool === 'get_issue_details') return (answers[args.issueId] || notFound)(args.issueId);
  throw new Error(`a look by id called Sentry's ${tool}`);
};
const byId = async (shortIds, answers, p = PATHS['not filed']) => {
  const sentryCalls = [];
  const {s, violations} = standInFor(p, {sentryRoute: byIdSentry(answers, sentryCalls)});
  const {output} = await require(HANDLER)({shortIds}, s.ctx);
  assert.ok(lookOutput(output), `outside the output schema: ${JSON.stringify(lookOutput.errors)}`);
  noWrite(s, violations, `by id ${shortIds}`);
  return {output, sentryCalls};
};

test('by short id: each issue asked, in any status, is told; one Sentry has no such issue for is said not checked, with Sentry\'s reason', async () => {
  const {output, sentryCalls} = await byId(['ACME-API-1', 'ACME-API-9'], {'ACME-API-1': (id) => detailsOf(id, {status: 'resolved'})});
  assert.deepStrictEqual(output.issues.map((i) => [i.shortId, i.status, i.filed.answer]), [['ACME-API-1', 'resolved', 'no']]);
  assert.ok(output.summary.startsWith('ACME-API-1: not filed. Sentry marks it resolved.'), output.summary);
  assert.ok(output.summary.includes('ACME-API-9: not checked: Sentry found no such issue for this key.'), output.summary);
  // Sentry was asked for each id's details, and searched for nothing
  assert.deepStrictEqual(sentryCalls.filter((t) => t !== 'find_organizations').sort(), ['get_issue_details', 'get_issue_details']);
  // no count: Sentry's numbers by id are all-time, never said as a window's
  assert.ok(!/"count"|"users"|events?\b/.test(JSON.stringify(output.issues)) && !/\bevents?\b/.test(output.summary), JSON.stringify(output));
});

test('by short id, a filed issue is told as by projects', async () => {
  const {output} = await byId(['ACME-API-1'], {'ACME-API-1': (id) => detailsOf(id)}, PATHS['filed, open']);
  assert.deepStrictEqual(output.issues[0].filed.answer, 'yes');
  assert.ok(output.summary.startsWith('ACME-API-1: filed as ENG-7.'), output.summary);
});

test('the input is either short ids or projects, never both or neither', async () => {
  const look = require(HANDLER);
  const {s} = standInFor(PATHS['not filed']);
  for (const bad of [{}, {shortIds: ['ACME-API-1'], projects: ['acme-api']}, {shortIds: []}, {shortIds: Array.from({length: 11}, (_, k) => `ACME-API-${k + 1}`)},
    {shortIds: ['ACME-API-1', 'ACME-API-1']}, {shortIds: ['acme-api-1']}, {shortIds: ['ACME-API-1'], window: 7}]) {
    await assert.rejects(look(bad, s.ctx), (e) => e != null && e.code === 'INPUT_REJECTED', JSON.stringify(bad));
  }
});

test('by projects, an issue Sentry\'s part couldn\'t read is said not checked, with its reason', async () => {
  const output = await answered(PATHS['not filed'], {over: {title: 42}});
  assert.deepStrictEqual(output.issues, []);
  assert.ok(/^ACME-API-1: not checked: [^.]+\./.test(output.summary), output.summary);
});

test('the status is said in Sentry\'s own word, except unresolved; one it can\'t read gets no sentence', () => {
  const T = require('../lib/lookup-texts');
  assert.strictEqual(T.statusText('resolved'), 'Sentry marks it resolved.');
  assert.strictEqual(T.statusText('ignored'), 'Sentry marks it ignored.');
  assert.strictEqual(T.statusText('resolved_in_next_release'), 'Sentry marks it resolved_in_next_release.');
  for (const s of ['unresolved', null, undefined, '', 'Resolved', 'resolved.', 'a b', 42]) assert.strictEqual(T.statusText(s), null, String(s));
});

// business's words, 12-17: the README's look paragraph and the lines that name the look, and the look's refusals
test('the README says the look in the cleared words', () => {
  const readme = require('./fixtures/text-lines').linesOf(path.join(REPO, 'README.md'));
  assert.ok(readme.includes('Two tools: `sentry_to_linear`, which drafts Sentry issues for Linear and files the ones you name, and `sentry_to_linear_lookup`, which only looks.'));
  assert.ok(readme.some((l) => l.includes(' It comments where Linear already has the issue, and creates only the issues named in the file input; given that input, it writes only for the issues named there, comments included. To look without writing, use `sentry_to_linear_lookup`. ')));
  assert.ok(readme.includes('`sentry_to_linear_lookup` only reads: it never writes to Linear or Sentry. Give it 1 to 10 Sentry short ids, in any project of the '
    + 'organization and any status, or 1 to 3 projects and a window as above, for their 10 most frequent unresolved issues together. For each issue it says '
    + 'whether it is already filed in Linear (yes, possibly or no, with the Linear issue), its status when Sentry marks it other than unresolved, who could '
    + 'look at it (its assignee in Sentry, and who last changed the files in its stack, found as above; never who caused it), and whether a write from this '
    + 'machine for it isn\'t known to have finished. An issue whose filing it couldn\'t tell, or that it couldn\'t check, is listed with why. It gives no '
    + 'counts for issues given by short id. The look-only tool shows a Sentry assignee\'s name, made plain and cut to 80 characters; the filing tool writes '
    + 'only a one-word name into Linear, where people without Sentry access read it. Neither shows anything with an @.'));
});

test('each input the look refuses is refused in the cleared words', async () => {
  const look = require(HANDLER);
  const {s} = standInFor(PATHS['not filed']);
  const said = async (input) => { try { await look(input, s.ctx); } catch (e) { return e.message.replace(/^INPUT_REJECTED: /, ''); } return null; };
  assert.strictEqual(await said({other: 1}), 'the only inputs are shortIds, or projects and window');
  assert.strictEqual(await said({}), 'give either shortIds or projects, not both');
  assert.strictEqual(await said({shortIds: ['ACME-API-1'], projects: ['acme-api']}), 'give either shortIds or projects, not both');
  assert.strictEqual(await said({shortIds: ['ACME-API-1'], window: 7}), 'window goes with projects only: issues asked by short id are read whatever their time');
  assert.strictEqual(await said({shortIds: []}), 'shortIds must be 1 to 10 different Sentry short ids, as Sentry shows them (PROJECT-1A2)');
  assert.strictEqual(await said({projects: []}), 'projects must be 1 to 3 different project slugs');
  assert.strictEqual(await said({projects: ['acme-api'], window: 3}), 'window must be 1, 7, 14 or 30 days');
});

test('an issue Sentry listed but couldn\'t read, with no short id, is said with its reason', () => {
  const {answerOf} = require('../lib/lookup');
  const report = {window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'}, issues: [],
    coverage: {issuesListed: 1, calls: 1, deadlineHit: false, notChecked: [{shortId: null, what: 'an answer this module can\'t read'}]}};
  const out = answerOf({sentry: {org: ORG, issues: []}, report, decisions: [], pending: null}, {projects: ['acme-api'], days: 7});
  assert.strictEqual(out.summary, 'An issue Sentry listed couldn\'t be checked: an answer this module can\'t read');
});

// From the independent review (12-17)
const reportWith = (issues, coverage = {}) => ({window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'}, issues,
  coverage: {issuesListed: issues.length, calls: 1, deadlineHit: false, notChecked: [], ...coverage}});
const entryWith = (shortId, over = {}) => ({shortId, link: `https://${ORG}.sentry.io/issues/${shortId}`, title: 't', level: 'error',
  firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', owner: {assignedTo: null}, github: {state: 'off'}, ...over});

test('the largest answer stays inside the output schema: ten issues with every sentence at its longest, and every not-checked line', () => {
  const {answerOf} = require('../lib/lookup');
  const id = (k) => `${'A'.repeat(49)}-${String(k).padStart(12, '1')}`;
  const file = 'src/'.padEnd(512, 'x');
  const commit = (n) => ({file: `${file.slice(0, 511)}${n}`, sha: 'a'.repeat(40), date: '2026-12-01T10:00:00Z', by: `${'b'.repeat(39)}[bot]`, named: true});
  const issues = Array.from({length: 10}, (_, k) => entryWith(id(k), {owner: {assignedTo: 'N'.repeat(80)},
    github: {state: 'ok', repo: 'acme-example/app', source: 'given', givenNotUsed: false, files: [commit(1), commit(2), commit(3)]}}));
  const notChecked = Array.from({length: 50}, (_, k) => ({shortId: `${'C'.repeat(49)}-${String(k).padStart(12, '2')}`, what: 'w'.repeat(200)}));
  const out = answerOf({sentry: {org: ORG, issues: issues.map((i) => ({shortId: i.shortId, status: 'resolved_in_next_release_long_word_x'}))},
    report: reportWith(issues, {notChecked}),
    decisions: issues.map((i) => ({shortId: i.shortId, action: 'draft', possible: {id: 'ABCDEFGHIJ-123456789', url: null, by: 'words'}})),
    pending: {output: {openIntents: issues.map((i) => ({key: `${ORG}/${i.shortId}`})), madeSince: []}}}, {projects: ['acme-api'], days: 7});
  assert.ok(out.summary.length > 6000, `the case is the largest: ${out.summary.length}`);
  assert.ok(lookOutput(out), JSON.stringify(lookOutput.errors));
});

test('a run whose time ran out before Sentry was searched says so, never an empty summary', () => {
  const {answerOf} = require('../lib/lookup');
  const out = answerOf({sentry: {org: ORG, issues: []}, report: reportWith([], {deadlineHit: true}), decisions: [], pending: null}, {projects: ['acme-api'], days: 7});
  assert.strictEqual(out.summary, 'Sentry wasn\'t searched: the call reached its time limit first. Try again later.');
});

test('one day is said in the singular', () => {
  const T = require('../lib/lookup-texts');
  assert.strictEqual(T.noIssues(['acme-api'], 1), 'No unresolved issues in acme-api in the last day.');
  assert.strictEqual(T.noIssues(['acme-api'], 7), 'No unresolved issues in acme-api in the last 7 days.');
});

test('a Linear list said complete with no items is an answer it can\'t read, never a shortened issue', async () => {
  const output = await answered({byLink: 'complete-no-items', byWord: []});
  assert.deepStrictEqual(output.couldntTell, [{shortId: 'ACME-API-1', why: 'answer'}]);
});

test('a possible match found by the link Linear\'s search by the link missed is said so', () => {
  const T = require('../lib/lookup-texts');
  assert.strictEqual(T.filedText('ACME-API-1', {answer: 'possibly', linear: {id: 'ENG-12', url: null}, by: 'link'}),
    'ACME-API-1: possibly filed as ENG-12: ENG-12\'s description holds the link, but Linear\'s search by the link didn\'t find it.');
});

test('the same nobody for several issues is said once, naming them; reasons that differ stay with each issue', () => {
  const {answerOf} = require('../lib/lookup');
  const entry = (n, github) => ({shortId: `ACME-API-${n}`, link: `https://${ORG}.sentry.io/issues/ACME-API-${n}`, title: 't', level: 'error',
    firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', owner: {assignedTo: null}, github});
  const run = (githubs, projects = githubs.map(() => 'acme-api')) => answerOf({sentry: {org: ORG, issues: githubs.map((g, k) => ({shortId: `ACME-API-${k + 1}`, project: projects[k]}))},
    report: {window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'}, coverage: {issuesListed: githubs.length, calls: 1, deadlineHit: false, notChecked: []},
      issues: githubs.map((g, k) => entry(k + 1, g))},
    decisions: githubs.map((g, k) => ({shortId: `ACME-API-${k + 1}`, action: 'create'})), pending: null, assigneesNamed: new Set()}, {projects: ['acme-api'], days: 7});
  const unset = {state: 'noRepo', why: 'unset'};
  const three = run([unset, unset, unset]);
  assert.strictEqual(three.summary, 'ACME-API-1: not filed. ACME-API-2: not filed. ACME-API-3: not filed. '
    + 'Nobody found for ACME-API-1, ACME-API-2 and ACME-API-3: the githubRepos setting names no repository for acme-api; set it with ch-local\'s `settings set ch-pack-sentry-to-linear.githubRepos` command, in your own terminal; the setting holds every project\'s repository in one value.');
  assert.ok(three.issues.every((i) => i.who.nobody === 'unset'), 'the answer\'s own field is kept for each');
  const two = run([{state: 'off'}, {state: 'off'}]);
  assert.strictEqual(two.summary, 'ACME-API-1: not filed. ACME-API-2: not filed. Nobody found for ACME-API-1 and ACME-API-2: no GitHub token is set up, so no commit was looked up.');
  // two projects with no repository: the words differ, so each issue keeps its own
  const mixed = run([unset, unset], ['acme-api', 'acme-web']);
  assert.strictEqual(mixed.summary, 'ACME-API-1: not filed. Nobody found: the githubRepos setting names no repository for acme-api; set it with ch-local\'s `settings set ch-pack-sentry-to-linear.githubRepos` command, in your own terminal; the setting holds every project\'s repository in one value. '
    + 'ACME-API-2: not filed. Nobody found: the githubRepos setting names no repository for acme-web; set it with ch-local\'s `settings set ch-pack-sentry-to-linear.githubRepos` command, in your own terminal; the setting holds every project\'s repository in one value.');
  const one = run([unset, {state: 'noFiles'}]);
  assert.ok(one.summary.includes('ACME-API-1: not filed. Nobody found: the githubRepos setting names no repository for acme-api; set it with ch-local\'s `settings set ch-pack-sentry-to-linear.githubRepos` command, in your own terminal; the setting holds every project\'s repository in one value.'), one.summary);
  assert.ok(one.summary.includes('ACME-API-2: not filed. Nobody found: the error\'s stack names no file to look up.'), one.summary);
});

const T = require('../lib/lookup-texts');
// more (ch-access-sentry's: true only when Sentry's search gave an 11th issue): one sentence when true, nothing when
// false, and a search not made keeps its own words (business's words pending, 12-17)
const MORE = 'Sentry\'s search gave more than 10 issues: only its 10 most frequent were taken, and the rest weren\'t read.';
const many = (n) => (tool, args) => {
  if (tool === 'search_issues') return result({issues: Array.from({length: n}, (_, k) => ({...item, shortId: `ACME-API-${k + 1}`}))});
  return sentry(tool, args);
};
const count = (s, part) => s.split(part).length - 1;

test('more: Sentry\'s search gave an 11th issue: the look says once that the rest weren\'t read (d)', async () => {
  const {s} = standInFor(PATHS['not filed'], {sentryRoute: many(11)});
  const {output} = await require(HANDLER)({projects: ['acme-api']}, s.ctx);
  assert.ok(lookOutput(output), JSON.stringify(lookOutput.errors));
  assert.strictEqual(output.more, true);
  assert.strictEqual(output.issues.length, 10);
  assert.strictEqual(count(output.summary, MORE), 1, output.summary);
});

test('more false with 10 issues: nothing about the rest, and nothing saying these are all (c)', async () => {
  const {s} = standInFor(PATHS['not filed'], {sentryRoute: many(10)});
  const {output} = await require(HANDLER)({projects: ['acme-api']}, s.ctx);
  assert.strictEqual(output.more, false);
  assert.strictEqual(output.issues.length, 10);
  assert.ok(!output.summary.includes('Sentry\'s search gave more') && !/\ball\b|these are the/i.test(output.summary), output.summary);
});

test('a search not made (the call\'s time ran out first): the not-searched words alone, never an empty or complete window (a)', async () => {
  // (the time passes the limit at Sentry's first answer, so its part makes no search: coverage.deadlineHit)
  let late = false;
  sentryClock.now = () => (late ? T0 + 37001 : T0);
  clock.now = sentryClock.now;
  try {
    const {s} = standInFor(PATHS['not filed'], {sentryRoute: (tool, args) => { late = true; return sentry(tool, args); }});
    const {output} = await require(HANDLER)({projects: ['acme-api']}, s.ctx);
    assert.ok(!s.calls.some((c) => /search_issues/.test(JSON.stringify(c))), 'no search');
    assert.strictEqual(output.coverage.deadlineHit, true);
    assert.strictEqual(output.more, false);
    assert.strictEqual(output.summary, T.NOT_SEARCHED);
    assert.ok(!output.summary.includes('No unresolved') && !output.summary.includes(MORE), output.summary);
  } finally {
    sentryClock.now = () => T0;
    clock.now = () => T0;
  }
});

test('more true and a cutoff after the search: the sentence and each issue not read are both said (b)', () => {
  const {answerOf} = require('../lib/lookup');
  const report = {window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'}, coverage: {issuesListed: 10, calls: 3, deadlineHit: true,
    notChecked: [{shortId: 'ACME-API-2', what: 'not read before the cutoff'}]},
  issues: [{shortId: 'ACME-API-1', link: LINK, title: 't', level: 'error', firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', owner: {assignedTo: null}, github: {state: 'off'}}]};
  const out = answerOf({sentry: {org: ORG, more: true, issues: [{shortId: 'ACME-API-1', project: 'acme-api'}]}, report, decisions: [{shortId: 'ACME-API-1', action: 'create'}], pending: null,
    assigneesNamed: new Set()}, {projects: ['acme-api'], days: 7});
  assert.strictEqual(out.more, true);
  assert.strictEqual(count(out.summary, MORE), 1, out.summary);
  assert.ok(out.summary.includes('ACME-API-2: not checked: not read before the cutoff.'), out.summary);
});

test('more with nothing left to show: the look says only that there are no issues, never the sentence about the rest', () => {
  const {answerOf} = require('../lib/lookup');
  const report = {window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'}, coverage: {issuesListed: 0, calls: 2, deadlineHit: false, notChecked: []}, issues: []};
  const out = answerOf({sentry: {org: ORG, more: true, issues: []}, report, decisions: [], pending: null, assigneesNamed: new Set()}, {projects: ['acme-api'], days: 7});
  assert.strictEqual(out.summary, T.noIssues(['acme-api'], 7));
});

test('an issue with no project to name keeps its own nobody line: it is never said once with others', () => {
  const {answerOf} = require('../lib/lookup');
  const entry = (n) => ({shortId: `ACME-API-${n}`, link: `https://${ORG}.sentry.io/issues/ACME-API-${n}`, title: 't', level: 'error',
    firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', owner: {assignedTo: null}, github: {state: 'noRepo', why: 'unset'}});
  const out = answerOf({sentry: {org: ORG, issues: []}, report: {window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'},
    coverage: {issuesListed: 2, calls: 1, deadlineHit: false, notChecked: []}, issues: [entry(1), entry(2)]},
  decisions: [{shortId: 'ACME-API-1', action: 'create'}, {shortId: 'ACME-API-2', action: 'create'}], pending: null, assigneesNamed: new Set()}, {projects: ['acme-api'], days: 7});
  assert.ok(!out.summary.includes('Nobody found for'), out.summary);
  assert.strictEqual(out.summary.split('Nobody found: ').length - 1, 2, out.summary);
});
