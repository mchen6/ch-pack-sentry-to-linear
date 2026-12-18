'use strict';
// The live deps, built from a run's config (a JSON file outside the repository: nothing account-specific is in code):
//   {home, record, sendLog, committedLog, session, timeZone, fixtureDir, fixtureCommit (cli.js holds the fixture app to it),
//    markerPrefix, settings, sentry: {keyFile, dsns: {a, b, c}} (the org and the projects are found at run time: resolve.js),
//    linear: {team, readKeyFile, teamKeyFile, otherTeam, otherTeamFixture}}
// The driver's reads go through the read-only Linear key and the Sentry key; only E11's refused calls use the team
// key. A run starts the runtime in the driver's home with the row's Linear key (the team key, or the read-only key
// for E8) and no GitHub key, and always stops it. Keys are read by path, by the client and the runtime only.
const path = require('node:path');
const R = require('./readback');
const L = require('./live');
const {REMOTES} = require('./runtime');
const {storeAge} = require('./home');
const {loadRecord, saveRecord} = require('./record');
const {resolveSentry, FIXTURE} = require('./resolve');
const {raisedSecrets} = require('./walk');

const WAIT_TRIES = 30;
const WAIT_EVERY_MS = 20000;

// whether the pack's pinned redact masks a shape's secret in its line
const REDACT = require(path.join(path.dirname(require.resolve('@countinghouse/ch-step-redact/package.json', {paths: [path.join(__dirname, '..', '..')]})), 'lib', 'rules.js'));
const masked = (shape) => !JSON.stringify(REDACT.redactLines([shape.line]).lines).includes(JSON.stringify(shape.secret).slice(1, -1));
// the kinds redact shows a line's values as: each tag in the redacted line that the line did not already hold, in order
const TAG_WORD = /<[A-Za-z][A-Za-z0-9]*>/g;
const tagsOf = (shape) => {
  const held = new Set(shape.line.match(TAG_WORD) || []);
  const out = [];
  for (const t of REDACT.redactLines([shape.line]).lines.join('\n').match(TAG_WORD) || []) if (!held.has(t) && !out.includes(t)) out.push(t);
  return out;
};

async function wire(config, {open, start, stop, raiseFn, now, sleep}) {
  // the fixture app's marker in its titles: the config's prefix and the run id
  if (typeof config.markerPrefix !== 'string' || config.markerPrefix === '') throw new Error('the config names no markerPrefix');
  const markerOf = (row) => `${config.markerPrefix}${row.runId}`;
  // (checked against the marker the fixture app's own sets put in their titles: a prefix that never matches would
  // leave every "no new issue" row passing on an empty list)
  const probe = 'marker-check';
  const made = require(path.join(config.fixtureDir, 'lib', 'sets.js')).setOf('e1', probe);
  if (!Array.isArray(made) || made.length === 0 || made.some((e) => e == null || e.spec == null || e.spec.marker !== markerOf({runId: probe}))) {
    throw new Error('the config\'s markerPrefix is not the marker the fixture app puts in its titles');
  }
  const clients = [];
  const opened = async (remote, keyFile) => {
    const c = await open({url: REMOTES[remote].url, scheme: REMOTES[remote].scheme, keyFile});
    clients.push(c);
    return c;
  };
  const closeAll = async () => { for (const c of clients.splice(0)) await c.close(); };
  let sentry;
  let read;
  let team;
  let found;
  try {
    sentry = await opened('sentry', config.sentry.keyFile);
    read = await opened('linear', config.linear.readKeyFile);
    team = await R.teamId(read.call, config.linear.team);
    found = await resolveSentry(sentry.call, config.sentry.dsns);
  } catch (e) {
    await closeAll();
    throw e;
  }
  let teamClient = null;
  let otherTeamId = null;
  const otherTeam = async () => (otherTeamId != null ? otherTeamId : (otherTeamId = await R.teamId(read.call, config.linear.otherTeam)));
  const slug = (p) => {
    const s = found.projects[p];
    if (s == null) throw new Error(`no fixture project ${FIXTURE[p] || p} in the config's DSNs`);
    return s;
  };
  const org = found.org;
  const log = (line) => L.appendLine(config.sendLog, line, {session: config.session, timeZone: config.timeZone, now: now()});
  const workspace = () => L.workspaceTotal(read.call);

  const deps = {
    now,
    team,
    markerOf,
    storeAge: () => storeAge(config.home, now()),
    record: {load: () => loadRecord(config.record), save: (r) => saveRecord(config.record, r)},
    reads: {
      windowCreates: () => R.windowCreates(read.call, team, now()),
      workspace,
      unresolved: (p) => R.unresolved(sentry.call, {org, project: slug(p)}),
      openMatches: (p) => R.openMatches(sentry.call, read.call, {org, project: slug(p), team}),
      marked: (marker, made) => R.marked(read.call, team, marker, now(), made),
      issueState: (id) => R.issueState(read.call, id),
      openHolders: (p) => R.openHolders(sentry.call, read.call, {org, project: slug(p), team}),
      markedComments: (id, shortId) => R.markedComments(read.call, id, shortId),
      otherTeamListing: async () => R.listing(read.call, await otherTeam()),
      refused: async (row) => {
        if (teamClient == null) teamClient = await opened('linear', config.linear.teamKeyFile);
        const t = await workspace();
        if (t.refused != null) throw new Error(`the workspace's issues couldn't be counted: ${t.refused}`);
        return L.refusedCalls(teamClient.call, config.linear.otherTeamFixture, {log, runId: row.runId, total: t.issues});
      },
      sentryText: (row) => L.markedText(sentry.call, {org, project: slug(row.project), marker: markerOf(row)}),
      // (the short ids of the errors the row raised, as Sentry lists them since its raise: the walk's K1 files only these)
      raisedIds: (row, sent) => L.markedIdsSince(sentry.call, {org, project: slug(row.project), since: sent.at, marker: markerOf(row)}),
      searchHits: (values) => L.searchHits(read.call, team, values),
      other: (link) => L.other(read.call, team, link),
    },
    // E9 checks every shape; a row raising chosen entries (the walk's) checks the lines those entries hold for its run
    // id, as the fixture's own setOf packs them, each kept only when the pinned redact masks it
    secrets: (row) => {
      const shapes = require(path.join(config.fixtureDir, 'lib', 'secret-shapes.js')).shapes();
      if (row.raise == null || row.raise.only == null) return {secrets: shapes.map((s) => s.secret)};
      const {setOf} = require(path.join(config.fixtureDir, 'lib', 'sets.js'));
      const {only, ...opts} = row.raise;
      let raised;
      try { raised = setOf(row.raise.set, row.runId, {only, project: opts.project}); } catch (e) { return {refused: `the walk's set couldn't be made for its run id: ${e.message}`}; }
      // (the fixture gives its entries in set order, each once)
      const numbers = [...new Set(only)].sort((a, b) => a - b);
      if (raised.length !== numbers.length) return {refused: `the walk's set gave ${raised.length} entries for ${numbers.length} numbers`};
      return raisedSecrets({entries: raised.map((e, k) => ({n: numbers[k], message: e.spec.message})), shapes, masks: masked, tagsOf});
    },
    raise: async (row) => {
      const {set, linkSet, ...opts} = row.raise;
      const entries = require(path.join(config.fixtureDir, 'lib', 'sets.js')).setOf(set, row.runId, {...opts, set: linkSet});
      const at = new Date(now()).toISOString();
      const r = await raiseFn({fixtureDir: config.fixtureDir, plan: row.raise, run: row.runId, dsns: config.sentry.dsns});
      return {...r, at, lines: L.firstLines(entries), lost: L.losesMarker(entries, markerOf(row))};
    },
    waitIngest: (row, sent) => L.waitFor({seen: () => L.seenSince(sentry.call, {org, project: slug(row.project), since: sent.at, marker: markerOf(row), lines: sent.lines}),
      want: row.events != null ? row.events : row.newIssues, sleep, tries: WAIT_TRIES, every: WAIT_EVERY_MS}),
    run: async (row) => {
      const rt = await start({home: config.home, config: {sentryOrg: org, linearTeam: config.linear.team, settings: config.settings || {},
        credentials: {sentry: config.sentry.keyFile, linear: row.key === 'read' ? config.linear.readKeyFile : config.linear.teamKeyFile}}});
      try {
        // (K0's look, read-only; K1 names the issues to file; a row with no file creates nothing, under (d'))
        const args = {projects: [slug(row.project)], window: 1, ...(Array.isArray(row.file) ? {file: row.file} : {})};
        const r = row.look === true ? await rt.call('sentry_to_linear_lookup', args) : await rt.run(args);
        if (r == null || r.isError !== false || r.structuredContent == null) throw new Error('the tool answered an error');
        return r.structuredContent;
      } finally {
        await stop(rt);
      }
    },
    log,
    sleep,
  };
  const close = closeAll;
  // the org and the projects, for the guard: never printed
  return {deps, close, org, private: [org, ...Object.values(found.projects)]};
}

module.exports = {wire};
