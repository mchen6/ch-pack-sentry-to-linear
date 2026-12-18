'use strict';
// The scenario in a real runtime: the package as packed, with its six parts as installed and packed, in the runtime this
// repository pins (stdio, --workerThread, --moduleSandbox enforce). Sentry's, Linear's and GitHub's MCP servers are local
// stand-ins (--remoteOriginMap, an acceptance-run option); in the packed copies each remote's url is moved to an
// .invalid origin, so no call can leave this machine. Every call a stand-in gets is logged by tool and arguments.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const A = require('../testing/linear-answers');

const REPO = path.join(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const SCOPE = path.join(REPO, 'node_modules', '@countinghouse');
const RUNTIME = path.dirname(require.resolve('countinghouse/package.json'));
const ENTRY = path.join(RUNTIME, 'bin', 'countinghouse-stdio.js');
const SDK = path.dirname(path.dirname(require.resolve('@modelcontextprotocol/sdk/client/index.js', {paths: [RUNTIME]})));
const {Server} = require(path.join(SDK, 'server', 'index.js'));
const {StreamableHTTPServerTransport} = require(path.join(SDK, 'server', 'streamableHttp.js'));
const {ListToolsRequestSchema, CallToolRequestSchema} = require(path.join(SDK, 'types.js'));

// the parts, by folder name (the package's name without its scope), and each one's remote, if it has one
const PARTS = fs.readdirSync(SCOPE).sort();
const REMOTE_OF = {sentry: 'ch-access-sentry', linear: 'ch-access-linear', github: 'ch-access-github'};
const remoteOf = (part) => {
  const pkg = JSON.parse(fs.readFileSync(path.join(SCOPE, part, 'package.json'), 'utf8'));
  return (pkg.countinghouse.remotes || [])[0] || null;
};
const REMOTES = Object.fromEntries(Object.entries(REMOTE_OF).map(([name, part]) => {
  const r = remoteOf(part);
  assert.ok(r != null && r.credential != null, `${part} declares no remote with a credential`);
  const credential = typeof r.credential === 'string' ? {env: r.credential} : r.credential;
  const url = `https://${name}-e2e.invalid${new URL(r.url).pathname}`;
  assert.ok(typeof credential.env === 'string', `${part}'s remote names no credential variable`);
  return [name, {tools: r.tools, env: credential.env, url, origin: new URL(url).origin}];
}));

// Synthetic, built at run time.
const tokenOf = (name) => ['fake', name, 'token', 'Q'.repeat(24)].join('-');
const ORG = 'acme-example';
const PROJECT = 'acme-api';
const HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString();
const dayOf = (isoTime) => isoTime.slice(0, 10);
// a Sentry issue's link, as the scenario writes it and searches Linear for it
const linkOf = (shortId) => `https://${ORG}.sentry.io/issues/${shortId}`;
// the search by a link, as it reaches Linear
const quoted = (shortId) => `"${linkOf(shortId)}"`;
// ch-access-linear's store, in its data directory under a runtime's home
const dataOf = (home) => path.join(home, 'module_data', '@countinghouse', 'ch-access-linear', 'data');
// the frame of a write not made for its own issue alone, as cleared
const AFTER = 'The run went on with the next one.';

// One MCP stand-in: stateless, one transport per request. `route(tool, args)` answers each tool call (an MCP result).
// With `keyRefused` set, every request is turned away with 401, as Linear's server does with a key it doesn't accept.
function standIn(name) {
  const s = {name, calls: [], errors: [], route: (tool) => { throw new Error(`no ${tool} call is expected`); }};
  s.server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      let message;
      try { message = body !== '' ? JSON.parse(body) : undefined; } catch { res.writeHead(400); return res.end(); }
      if (s.keyRefused === true) {
        res.writeHead(401, {'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer error="invalid_token"'});
        return res.end(JSON.stringify({error: 'invalid_token'}));
      }
      try {
        const mcp = new Server({name: `${name}-stand-in`, version: '0'}, {capabilities: {tools: {}}});
        mcp.setRequestHandler(ListToolsRequestSchema, async () => ({tools: REMOTES[name].tools.map((t) => ({name: t, inputSchema: {type: 'object'}}))}));
        mcp.setRequestHandler(CallToolRequestSchema, async (r) => {
          s.calls.push({tool: r.params.name, args: r.params.arguments});
          try {
            return await s.route(r.params.name, r.params.arguments || {});
          } catch (e) {
            s.errors.push(String(e && e.message));
            throw e;
          }
        });
        const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
        res.on('close', () => { transport.close(); mcp.close(); });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, message);
      } catch (e) {
        s.errors.push(String(e && e.stack));
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
  });
  return new Promise((resolve, reject) => {
    s.server.once('error', reject);
    s.server.listen(0, '127.0.0.1', () => { s.port = s.server.address().port; resolve(s); });
  });
}
const closeStandIn = (s) => new Promise((resolve) => { if (s == null) return resolve(); s.server.closeAllConnections(); s.server.close(() => resolve()); });

// Sentry's answers (structured content, as its MCP server gives it)
const structured = (body) => ({content: [{type: 'text', text: 'see structuredContent'}], structuredContent: body});
const FIRST_SEEN = iso(Date.now() - 30 * HOUR);
const SENTRY = {
  orgs: () => structured({organizations: [{slug: ORG, regionUrl: 'https://us.sentry.io', webUrl: `https://${ORG}.sentry.io`}], hasMore: false, nextCursor: null}),
  search: (items) => structured({issues: items}),
  item: (shortId, over = {}) => ({shortId, projectSlug: PROJECT, title: 'TypeError: boom in retry', culprit: 'lib/retry.js in retry',
    occurrences: 3, usersImpacted: 1, firstSeen: FIRST_SEEN, lastSeen: iso(Date.now() - HOUR), assignedTo: null, ...over}),
  details: (shortId, frames = [{filename: 'lib/retry.js', function: 'retry', lineNo: 12, inApp: true}]) => structured({
    issue: {shortId, firstSeen: FIRST_SEEN}, event: {tags: [{key: 'level', value: 'error'}], exceptions: [{stacktrace: {frames}}]}})
};

const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f, JSON.stringify(v)); };

// the files npm packs of a package folder, copied as they are (npm through node, so it runs on Windows too; no tar)
function copyPacked(src, dst) {
  const cli = /npm-cli\.c?js$/.test(process.env.npm_execpath || '') ? process.env.npm_execpath : null;
  const npm = cli ? [process.execPath, [cli]] : ['npm', []];
  const packed = spawnSync(npm[0], [...npm[1], 'pack', '--dry-run', '--json', '--ignore-scripts'], {cwd: src, encoding: 'utf8', shell: !cli && process.platform === 'win32'});
  assert.strictEqual(packed.status, 0, packed.stderr);
  for (const {path: f} of JSON.parse(packed.stdout)[0].files) {
    fs.mkdirSync(path.dirname(path.join(dst, f)), {recursive: true});
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
  }
  return dst;
}

// the scenario and every part, packed, each remote moved to its .invalid origin in the copy
function build(home, {omit = []} = {}) {
  const packs = path.join(home, 'packs');
  const sc = copyPacked(REPO, path.join(packs, PKG.name.split('/').pop()));
  const parts = PARTS.filter((part) => !omit.includes(part)).map((part) => {
    const dir = copyPacked(path.join(SCOPE, part), path.join(packs, part));
    const name = Object.keys(REMOTE_OF).find((n) => REMOTE_OF[n] === part);
    if (name != null) {
      const pj = path.join(dir, 'package.json');
      const pkg = JSON.parse(fs.readFileSync(pj, 'utf8'));
      pkg.countinghouse.remotes[0].url = REMOTES[name].url;
      fs.writeFileSync(pj, JSON.stringify(pkg));
    }
    return dir;
  });
  return {packs, sc, parts};
}

// one runtime start, over stdio, with each part's settings in --moduleSettings; rt.run(args) answers the scenario's
// MCP result
// (omit: parts left out of the runtime; edit(packs): a change to the packed copies before the start; file: the
// settings in a settings file instead, {<package>: {<setting>: value}}, through --settingsFile; settings: more settings, in
// the same shape, added to either; allowed: the remotes whose credential --remoteCredentials allows, every one unless said)
async function start(home, standIns, {credentials = Object.keys(REMOTES), allowed = Object.keys(REMOTES), omit, edit, file, settings = {}} = {}) {
  const {packs, sc, parts} = build(home, {omit});
  if (edit) edit(packs);
  const allowance = path.join(home, 'remote-credentials.json');
  writeJson(allowance, Object.fromEntries(allowed.map((name) => [REMOTES[name].origin, [REMOTES[name].env]])));
  const settingsFile = path.join(home, file != null ? 'settings.json' : 'module-settings.json');
  // (each package's settings merged one by one: a package named in both keeps the settings of each)
  const merged = (base) => Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(settings)])].map((pkg) => [pkg, {...base[pkg], ...settings[pkg]}]));
  if (file != null) {
    writeJson(settingsFile, {version: 1, values: Object.fromEntries(Object.entries(merged(file)).flatMap(([pkg, v]) => Object.entries(v).map(([k, x]) => [`module.${pkg}.${k}`, x])))});
  } else {
    writeJson(settingsFile, merged({'@countinghouse/ch-access-sentry': {sentryOrg: ORG}, '@countinghouse/ch-access-linear': {linearTeam: 'ENG'}}));
  }
  const env = {...process.env, COUNTINGHOUSE_ACCEPTANCE: '1'};
  for (const r of Object.values(REMOTES)) delete env[r.env];
  for (const name of credentials) env[REMOTES[name].env] = tokenOf(name);
  const child = spawn(process.execPath, [ENTRY, '--workerThread', '--moduleSandbox', 'enforce', '--store', 'local',
    '--storePath', path.join(home, 'store'), '--modulePath', path.join(home, 'modules'), '--moduleDataPath', path.join(home, 'module_data'),
    '--modulesRoot', packs, '--loadModule', sc, ...parts.flatMap((p) => ['--partDir', p]), '--requestTimeout', '60',
    '--remoteCredentials', allowance, file != null ? '--settingsFile' : '--moduleSettings', settingsFile,
    ...Object.entries(standIns).flatMap(([name, s]) => ['--remoteOriginMap', `${REMOTES[name].origin}=http://127.0.0.1:${s.port}`])],
  {env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32'});
  const rt = {child, err: ''};
  try {
    return await ready(rt);
  } catch (e) {
    await stop(rt);
    throw e;
  }
}

async function ready(rt) {
  const {child} = rt;
  let partial = '';
  const waiting = new Map();
  child.stdin.on('error', () => {}); // a write after the runtime exited: the request fails below instead
  // (decoded as a stream: a character split across two chunks stays whole)
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.once('error', (e) => {
    rt.failed = e;
    for (const settle of waiting.values()) settle(null, new Error(`the runtime could not be started: ${e.message}`));
    waiting.clear();
  });
  child.once('exit', (code, signal) => {
    for (const settle of waiting.values()) settle(null, new Error(`the runtime exited (${code}, ${signal}): ${rt.err.slice(-2000)}`));
    waiting.clear();
  });
  // (the runtime's last 8 KB of standard error; its sandbox mode line and its ready line are noted as they pass)
  child.stderr.on('data', (d) => {
    const seen = rt.err + d;
    if (/module sandbox: mode enforce/.test(seen)) rt.enforced = true;
    if (/countinghouse ready/.test(seen)) rt.isReady = true;
    rt.err = seen.slice(-8192);
  });
  child.stdout.on('data', (d) => {
    const lines = (partial + d).split('\n');
    partial = lines.pop();
    for (const l of lines) {
      let m = null;
      try { m = JSON.parse(l); } catch { continue; }
      if (m != null && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    }
  });
  // (the parts load after stdio is served: tools/list waits for the ready line, at most 60 s)
  const until = Date.now() + 60000;
  while (rt.isReady !== true && Date.now() < until && child.exitCode == null && rt.failed == null) await new Promise((r) => setTimeout(r, 100));
  assert.ok(rt.isReady === true, `the runtime did not say it is ready: ${rt.err.slice(-2000)}`);
  let id = 1;
  const request = (method, params) => new Promise((resolve, reject) => {
    const n = id++;
    const timer = setTimeout(() => { waiting.delete(n); reject(new Error(`no answer to ${method}: ${rt.err.slice(-2000)}`)); }, 90000); // (past --requestTimeout 60: the runtime's answer comes first)
    waiting.set(n, (m, e) => { clearTimeout(timer); if (e) reject(e); else resolve(m); });
    if (rt.failed != null || child.exitCode != null || child.signalCode != null) { waiting.get(n)(null, new Error(`the runtime exited: ${rt.err.slice(-2000)}`)); waiting.delete(n); return; }
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: n, method, params}) + '\n');
  });
  // each request in the current revision's form: no initialize, its version and capabilities in its own _meta
  const meta = {'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}};
  const listed = await request('tools/list', {_meta: meta});
  assert.ok(listed.result != null, `${JSON.stringify(listed).slice(0, 800)} ${rt.err.slice(-2000)}`);
  rt.tools = listed.result.tools.map((t) => t.name);
  rt.listed = listed.result.tools;
  rt.call = async (name, args) => {
    const r = await request('tools/call', {name, arguments: args, _meta: meta});
    assert.ok(r.result != null, `${JSON.stringify(r).slice(0, 800)} ${rt.err.slice(-2000)}`);
    return r.result;
  };
  rt.run = (args) => rt.call('sentry_to_linear', args);
  return rt;
}

// the runtime and everything it started: its process group, off Windows
// (SIGTERM, then after 10 s SIGKILL; off Windows the group is signalled even when its leader has gone)
async function stop(rt) {
  if (rt == null || rt.child.pid == null) return;
  const {child} = rt;
  const done = child.exitCode != null || child.signalCode != null;
  const exited = done ? Promise.resolve() : new Promise((resolve) => child.once('exit', resolve));
  const signal = (sig) => {
    if (process.platform === 'win32') { if (!done) child.kill(sig); return; }
    try { process.kill(-child.pid, sig); } catch { /* the group is gone */ }
  };
  child.stdin.end();
  signal('SIGTERM');
  let timer = null;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), 10000); });
  if (await Promise.race([exited, late]) === 'late') { signal('SIGKILL'); await exited; }
  clearTimeout(timer);
}

// The calls the stand-ins got: tools(name) by tool; ordered(name, expected) as [tool, the argument that tells them
// apart], in order, against an expected list in which a nested list is a group of calls made at once, in any order
// among themselves; noErrors() that no stand-in failed; reset() empties the logs.
const keyOf = ({tool, args}) => [tool, args.query || args.issueId || args.id || (args.createdAt ? 'createdAt' : null)];
function callsOf(standIns) {
  const tools = (name) => standIns[name].calls.map((c) => c.tool);
  const ordered = (name, expected) => {
    const got = standIns[name].calls.map(keyOf);
    const flat = [];
    let at = 0;
    for (const step of expected) {
      if (typeof step[0] === 'string') { flat.push(step); at++; continue; }
      const part = got.slice(at, at + step.length);
      const sort = (l) => l.map((x) => JSON.stringify(x)).sort();
      assert.deepStrictEqual(sort(part), sort(step), `${name}: the calls made at once, from call ${at}`);
      flat.push(...part);
      at += step.length;
    }
    assert.deepStrictEqual(got, flat, `${name}'s calls`);
  };
  const noErrors = () => assert.deepStrictEqual(Object.fromEntries(Object.entries(standIns).map(([n, st]) => [n, st.errors])), {sentry: [], linear: [], github: []});
  const reset = () => { for (const st of Object.values(standIns)) { st.calls.length = 0; st.errors.length = 0; } };
  return {tools, ordered, noErrors, reset};
}

// ch-access-linear's store under a runtime's home: setStore(home, doc) starts a row from the store it names (none, or
// a document), never a lock; storeOf(home) reads it back; aged() is a store kept for more than a day, with no
// records, so comments are counted against their limit, not drafted
const storeFile = (home) => path.join(dataOf(home), 'store.json');
function setStore(home, doc) {
  fs.mkdirSync(dataOf(home), {recursive: true});
  fs.rmSync(path.join(dataOf(home), 'store.lock'), {recursive: true, force: true});
  if (doc == null) fs.rmSync(storeFile(home), {force: true});
  else fs.writeFileSync(storeFile(home), JSON.stringify(doc), {mode: 0o600});
}
const storeOf = (home) => JSON.parse(fs.readFileSync(storeFile(home), 'utf8'));
const aged = () => ({v: 1, first: Date.now() - 25 * HOUR, intents: [], made: []});

// one runtime start for a row of its own: fn(rt, standIns, home) runs with the runtime up; everything stops after
async function own(opts, fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-pack-sentry-to-linear-e2e-'));
  const standIns = {};
  let rt = null;
  try {
    for (const name of Object.keys(REMOTES)) standIns[name] = await standIn(name);
    rt = await start(home, standIns, opts);
    assert.ok(rt.enforced === true, `the runtime did not say its sandbox's mode is enforce: ${rt.err.slice(-2000)}`);
    await fn(rt, standIns, home);
  } finally {
    await stop(rt);
    for (const s of Object.values(standIns)) await closeStandIn(s);
    fs.rmSync(home, {recursive: true, force: true});
  }
}

test('the scenario in a real runtime', {timeout: 300000}, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-pack-sentry-to-linear-e2e-'));
  const standIns = {};
  let rt = null;
  try {
    for (const name of Object.keys(REMOTES)) standIns[name] = await standIn(name);
    rt = await start(home, standIns);
    assert.ok(rt.enforced === true, `the runtime did not say its sandbox's mode is enforce: ${rt.err.slice(-2000)}`);
    assert.ok(rt.tools.includes('sentry_to_linear'), `the scenario's tool is not listed: ${JSON.stringify(rt.tools)} ${rt.err.slice(-2000)}`);

    const {tools, ordered, noErrors, reset} = callsOf(standIns);
    // what the create-and-comment run left: its store, and what it sent (the same run again starts from it)
    const firstRun = {};

    await t.test('no issue in the window: Sentry is read, nothing is written', async () => {
      reset();
      standIns.sentry.route = async (tool) => (tool === 'find_organizations' ? SENTRY.orgs() : SENTRY.search([]));
      standIns.linear.route = async () => A.getTeamAnswer();
      const r = await rt.run({projects: [PROJECT]});
      assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
      const out = r.structuredContent;
      for (const k of ['issues', 'written', 'writtenEarlier', 'failed', 'mayHaveBeenMade', 'drafted']) assert.deepStrictEqual(out[k], [], k);
      assert.deepStrictEqual(out.coverage, {issuesListed: 0, calls: 2, deadlineHit: false, notChecked: []});
      assert.strictEqual(out.summary, 'Sentry returned no unresolved issue in the window for the projects asked. If you expected some, check the project names, and that your Sentry key\'s user is a member of those projects.');
      assert.deepStrictEqual(tools('sentry'), ['find_organizations', 'search_issues']);
      assert.deepStrictEqual(standIns.sentry.calls[1].args, {organizationSlug: ORG, regionUrl: 'https://us.sentry.io',
        query: `is:unresolved project:${PROJECT} lastSeen:-7d`, limit: 11, sort: 'freq', period: '7d'});
      assert.deepStrictEqual(tools('linear'), ['get_team']);
      assert.deepStrictEqual(tools('github'), []);
      noErrors();
    });

    // (the schema lets 3 through; the handler refuses it, and its words reach the caller)
    await t.test('a window of 3 days: the call is refused with the reason, and nothing is called', async () => {
      reset();
      for (const name of Object.keys(standIns)) standIns[name].route = async (tool) => { throw new Error(`no ${tool} call is expected`); };
      const r = await rt.run({projects: [PROJECT], window: 3});
      assert.strictEqual(r.isError, true, JSON.stringify(r).slice(0, 800));
      assert.strictEqual((r._meta || {})['countinghouse/code'], 'INPUT_REJECTED', JSON.stringify(r).slice(0, 800));
      assert.ok(r.content[0].text.includes('window must be 1, 7, 14 or 30 days: for another number, Sentry\'s event counts would cover more days than the window'),
        JSON.stringify(r).slice(0, 800));
      assert.deepStrictEqual([tools('sentry'), tools('linear'), tools('github')], [[], [], []]);
      noErrors();
    });

    await t.test('a new issue is created and an issue matching an open Linear one gets a comment', async () => {
      reset();
      setStore(home, aged());
      // a fake token, built at run time: the redact step's githubToken shape
      const secret = ['ghp', '_', 'aB3dE5fG7hJ9'.repeat(3)].join('');
      const [NEW, MATCHED] = ['ACME-API-1', 'ACME-API-2'];
      const items = [SENTRY.item(NEW, {title: `Error: request refused with ${secret}`}), SENTRY.item(MATCHED, {title: 'RangeError: page out of range'})];
      standIns.sentry.route = async (tool, args) => {
        if (tool === 'find_organizations') return SENTRY.orgs();
        if (tool === 'search_issues') return SENTRY.search(items);
        return SENTRY.details(args.issueId);
      };
      const holder = A.listItem({id: 'ENG-1', uuid: A.uuidOf(1), title: 'RangeError: page out of range',
        url: 'https://linear.app/acme-example/issue/ENG-1/rangeerror-page-out-of-range',
        description: `Sentry issue: [${linkOf(MATCHED)}](<${linkOf(MATCHED)}>)`, createdAt: iso(Date.now() - 48 * HOUR)});
      standIns.linear.route = async (tool, args) => {
        if (tool === 'get_team') return A.getTeamAnswer();
        if (tool === 'list_issues') return A.listIssuesAnswer(args.query === quoted(MATCHED) ? [holder] : []);
        if (tool === 'save_issue') return A.saveIssueAnswer({id: 'ENG-7', uuid: A.uuidOf(7), title: args.title, description: args.description,
          url: 'https://linear.app/acme-example/issue/ENG-7/sentry-acme-api-1-error-request-refused'});
        if (tool === 'get_issue') return A.getIssueAnswer(holder);
        if (tool === 'list_comments') return A.listCommentsAnswer([]);
        if (tool === 'save_comment') return A.saveCommentAnswer({id: A.uuidOf(901), body: args.body});
        throw new Error(`no ${tool} call is expected`);
      };
      const r = await rt.run({projects: [PROJECT], file: ['ACME-API-1', MATCHED]});
      assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
      const out = r.structuredContent;

      // the answer's words, and each draft as written, from what Sentry served
      assert.strictEqual(out.summary, '2 Sentry issues in the window, most frequent first: 1 with a Linear issue (commented); 1 with none (created).');
      const [from, to] = [dayOf(out.window.from), dayOf(out.window.to)];
      const counts = `3 events from ${from} to ${to}, 1 user affected (Sentry's counts)`;
      const draftOf = (id) => out.issues.find((x) => x.shortId === id).draft;
      assert.deepStrictEqual(draftOf(NEW), {kind: 'issue', title: `Sentry ${NEW}: Error: request refused with <githubToken>`,
        body: [`Sentry issue: ${linkOf(NEW)}`, '', 'Sentry\'s title:', '```', 'Error: request refused with <githubToken>', '```', '',
          `${counts}. First seen ${dayOf(items[0].firstSeen)}, last seen ${dayOf(items[0].lastSeen)}.`,
          'In-app frames:', '```', 'lib/retry.js:12 in retry', '```',
          'No commit could be checked (no GitHub repository is set for this Sentry project).'].join('\n')});
      assert.deepStrictEqual(draftOf(MATCHED), {kind: 'comment', on: 'ENG-1',
        body: [`Added by countinghouse from Sentry; events through ${dayOf(items[1].lastSeen)}`,
          `Sentry counts 3 events of ${MATCHED} from ${from} to ${to}, 1 user affected; last seen ${dayOf(items[1].lastSeen)}. This period can overlap the one in an earlier comment.`,
          `Sentry issue: ${linkOf(MATCHED)}`].join('\n')});

      // Sentry: the org check, one search, then the issues' details, at once
      ordered('sentry', [['find_organizations', ORG], ['search_issues', `is:unresolved project:${PROJECT} lastSeen:-7d`],
        [['get_issue_details', NEW], ['get_issue_details', MATCHED]]]);
      // Linear: the team; both issues' link searches at once; the new issue's possible-match search; then the writes
      // one at a time -- the create (team, its link searched again, the team's creates of the last day, the save), then
      // the comment (team, its link searched again, the issue, its comments, the save)
      ordered('linear', [['get_team', 'ENG'], [['list_issues', quoted(NEW)], ['list_issues', quoted(MATCHED)]], ['list_issues', `${NEW} request`],
        ['get_team', 'ENG'], ['list_issues', quoted(NEW)], ['list_issues', 'createdAt'], ['save_issue', null],
        ['get_team', 'ENG'], ['list_issues', quoted(MATCHED)], ['get_issue', A.uuidOf(1)], ['list_comments', A.uuidOf(1)], ['save_comment', A.uuidOf(1)]]);
      assert.deepStrictEqual(tools('github'), []);
      noErrors();

      // what was written, as the answer and the store record it
      assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind, w.identifier, w.linearId]),
        [[NEW, 'create', 'ENG-7', A.uuidOf(7)], [MATCHED, 'comment', 'ENG-1', A.uuidOf(1)]]);
      for (const k of ['failed', 'mayHaveBeenMade', 'drafted', 'writtenEarlier']) assert.deepStrictEqual(out[k], [], k);
      const st = storeOf(home);
      assert.deepStrictEqual(st.intents, []);
      assert.deepStrictEqual(st.made.map((m) => [m.key, m.kind, m.identifier, m.linearId]),
        [[`${ORG}/${NEW}`, 'create', 'ENG-7', A.uuidOf(7)], [`${ORG}/${MATCHED}`, 'comment', 'ENG-1', A.uuidOf(1)]]);

      // the text Linear receives is the cleaned text: the token is masked in the title and the description, and is
      // nowhere in any call, the answer or the store
      const save = standIns.linear.calls.find((c) => c.tool === 'save_issue').args;
      assert.ok(save.title.includes('<githubToken>') && save.description.includes('<githubToken>'), JSON.stringify(save));
      for (const [what, v] of [['the calls', Object.values(standIns).map((st2) => st2.calls)], ['the answer', r], ['the store', st]]) {
        assert.ok(!JSON.stringify(v).includes(secret), `the token is in ${what}`);
      }
      firstRun.store = st;
      firstRun.comment = standIns.linear.calls.find((c) => c.tool === 'save_comment').args.body;
      firstRun.save = save;
    });

    await t.test('a team at its limit on new issues: the new issues are drafted, and nothing is saved', async () => {
      reset();
      // 20 creates for this organization in the team in the last hour, as this machine's store records them: the limit
      const made = Array.from({length: 20}, (_, k) => ({key: `${ORG}/ACME-API-${100 + k}`, kind: 'create', linearId: A.uuidOf(100 + k),
        teamId: A.TEAM_ID, identifier: `ENG-${100 + k}`, url: null, at: Date.now() - HOUR}));
      setStore(home, {...aged(), made});
      const NEW = ['ACME-API-3', 'ACME-API-4'];
      standIns.sentry.route = async (tool, args) => {
        if (tool === 'find_organizations') return SENTRY.orgs();
        if (tool === 'search_issues') return SENTRY.search(NEW.map((id, k) => SENTRY.item(id, {title: `TypeError: boom ${k + 3}`})));
        return SENTRY.details(args.issueId);
      };
      standIns.linear.route = async (tool) => {
        if (tool === 'get_team') return A.getTeamAnswer();
        if (tool === 'list_issues') return A.listIssuesAnswer([]);
        throw new Error(`no ${tool} call is expected`);
      };
      const r = await rt.run({projects: [PROJECT], file: ['ACME-API-3', 'ACME-API-4']});
      assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
      const out = r.structuredContent;
      // the first new issue is refused at the limit; the limit then drafts the rest of the run's new issues, untried
      assert.deepStrictEqual(out.failed.map(({text, ...f}) => f), [{shortId: NEW[0], kind: 'create', why: 'cap', cap: 'creates'}]);
      assert.deepStrictEqual(out.drafted.map(({text, ...d}) => d), [{shortId: NEW[1], why: 'capped'}]);
      assert.deepStrictEqual([out.summary, out.failed[0].text, out.drafted[0].text], [
        '2 Sentry issues in the window, most frequent first: 2 with none (1 not written, 1 drafted).',
        'This pack has reached its limit on new issues in this team (at most 20 for each Sentry organization in any 24 hours), so the rest of the new issues are drafts.',
        'Drafted: new issues aren\'t being written in this run (see above).']);
      assert.deepStrictEqual(out.writtenEarlier.map((w) => w.text), made.map((m) => `Written by an earlier run in about the last day: ${m.identifier}`));
      for (const k of ['written', 'mayHaveBeenMade']) assert.deepStrictEqual(out[k], [], k);
      // the store's 20 creates are earlier runs' writes in about the last day
      assert.deepStrictEqual(out.writtenEarlier.map((w) => [w.shortId, w.kind, w.identifier]), made.map((m) => [m.key.split('/')[1], 'create', m.identifier]));
      // each one's draft is in the answer, for the person to copy
      for (const id of NEW) {
        const i = out.issues.find((x) => x.shortId === id);
        assert.ok(i != null && typeof i.draft === 'object' && i.draft != null && JSON.stringify(i.draft).includes(linkOf(id)), `${id}: ${JSON.stringify(i)}`);
      }
      // Linear: the reads, then one create's checks up to its limit's read-back; no save of any kind
      ordered('linear', [['get_team', 'ENG'], [['list_issues', quoted(NEW[0])], ['list_issues', quoted(NEW[1])]],
        [['list_issues', `${NEW[0]} TypeError`], ['list_issues', `${NEW[1]} TypeError`]],
        ['get_team', 'ENG'], ['list_issues', quoted(NEW[0])], ['list_issues', 'createdAt']]);
      assert.deepStrictEqual(tools('github'), []);
      noErrors();
      // the store is as it was: no intent opened, no record added
      const st = storeOf(home);
      assert.deepStrictEqual([st.intents.length, st.made.length], [0, 20]);
    });

    await t.test('the same run again within the day: no second create, and no second comment', async () => {
      assert.ok(firstRun.store != null, 'the create-and-comment run ran first');
      reset();
      setStore(home, firstRun.store);
      const [NEW, MATCHED] = ['ACME-API-1', 'ACME-API-2'];
      const madeAt = (key) => iso(firstRun.store.made.find((m) => m.key === `${ORG}/${key}`).at);
      standIns.sentry.route = async (tool, args) => {
        if (tool === 'find_organizations') return SENTRY.orgs();
        if (tool === 'search_issues') return SENTRY.search([SENTRY.item(NEW, {title: 'Error: request refused'}), SENTRY.item(MATCHED, {title: 'RangeError: page out of range'})]);
        return SENTRY.details(args.issueId);
      };
      // Linear as the first run left it: the issue it created holds its link and is found by it; ENG-1 holds its comment
      const created = A.listItem({id: 'ENG-7', uuid: A.uuidOf(7), title: firstRun.save.title, description: firstRun.save.description,
        url: 'https://linear.app/acme-example/issue/ENG-7/sentry-acme-api-1-error-request-refused', createdAt: madeAt(NEW)});
      const holder = A.listItem({id: 'ENG-1', uuid: A.uuidOf(1), title: 'RangeError: page out of range',
        url: 'https://linear.app/acme-example/issue/ENG-1/rangeerror-page-out-of-range',
        description: `Sentry issue: [${linkOf(MATCHED)}](<${linkOf(MATCHED)}>)`, createdAt: iso(Date.now() - 48 * HOUR)});
      standIns.linear.route = async (tool, args) => {
        if (tool === 'get_team') return A.getTeamAnswer();
        if (tool === 'list_issues') return A.listIssuesAnswer(args.query === quoted(NEW) ? [created] : args.query === quoted(MATCHED) ? [holder] : []);
        if (tool === 'get_issue') return A.getIssueAnswer(args.id === A.uuidOf(7) ? created : holder);
        if (tool === 'list_comments') return A.listCommentsAnswer(args.issueId === A.uuidOf(1) ? [A.comment({id: A.uuidOf(901), body: firstRun.comment, createdAt: madeAt(MATCHED)})] : []);
        throw new Error(`no ${tool} call is expected`);
      };
      const r = await rt.run({projects: [PROJECT], file: ['ACME-API-1', MATCHED]});
      assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
      const out = r.structuredContent;
      // each comment is tried and refused by the write tool for that issue alone: the issue the first run created gets
      // none (its create counts as its last write), the one it commented on gets none (one a day); the run goes on
      assert.deepStrictEqual(out.failed.map(({text, ...f}) => f), [{shortId: NEW, kind: 'comment', why: 'cap', cap: 'afterCreate'},
        {shortId: MATCHED, kind: 'comment', why: 'cap', cap: 'oneADay'}]);
      for (const k of ['written', 'mayHaveBeenMade', 'drafted']) assert.deepStrictEqual(out[k], [], k);
      assert.deepStrictEqual(out.writtenEarlier.map((w) => [w.shortId, w.kind, w.identifier]), [[NEW, 'create', 'ENG-7'], [MATCHED, 'comment', 'ENG-1']]);
      assert.deepStrictEqual([out.summary, ...out.failed.map((f) => f.text), ...out.writtenEarlier.map((w) => w.text)], [
        '2 Sentry issues in the window, most frequent first: 2 with a Linear issue (not written).',
        `Not written: this pack created this Linear issue in the last day, so it adds no comment to it yet. ${AFTER}`,
        `Not written: this pack already commented on this Linear issue in the last day. ${AFTER}`,
        'Written by an earlier run in about the last day: ENG-7 https://linear.app/acme-example/issue/ENG-7',
        'Written by an earlier run in about the last day: ENG-1 https://linear.app/acme-example/issue/ENG-1']);
      for (const id of [NEW, MATCHED]) {
        const i = out.issues.find((x) => x.shortId === id);
        assert.ok(i != null && i.draft != null && JSON.stringify(i.draft).includes(linkOf(id)), `${id}: ${JSON.stringify(i)}`);
      }
      // Linear: both issues are matched (no possible-match search); each comment's checks read the issue and its
      // comments, and nothing is saved
      ordered('linear', [['get_team', 'ENG'], [['list_issues', quoted(NEW)], ['list_issues', quoted(MATCHED)]],
        ['get_team', 'ENG'], ['list_issues', quoted(NEW)], ['get_issue', A.uuidOf(7)], ['list_comments', A.uuidOf(7)],
        ['get_team', 'ENG'], ['list_issues', quoted(MATCHED)], ['get_issue', A.uuidOf(1)], ['list_comments', A.uuidOf(1)]]);
      ordered('sentry', [['find_organizations', ORG], ['search_issues', `is:unresolved project:${PROJECT} lastSeen:-7d`],
        [['get_issue_details', NEW], ['get_issue_details', MATCHED]]]);
      assert.deepStrictEqual(tools('github'), []);
      noErrors();
      // the store is as the first run left it
      assert.deepStrictEqual(storeOf(home), firstRun.store);
    });

    await t.test('Sentry refuses the search: Linear is not called, and the answer names the failed read', async () => {
      reset();
      setStore(home, aged());
      standIns.sentry.route = async (tool) => (tool === 'find_organizations' ? SENTRY.orgs()
        : {isError: true, content: [{type: 'text', text: JSON.stringify({status: 500, message: 'a stand-in error'})}]});
      standIns.linear.route = async (tool) => { throw new Error(`no ${tool} call is expected`); };
      const r = await rt.run({projects: [PROJECT]});
      // the run ends with Sentry's refusal, named by its code; the org check and the search were the only calls
      assert.strictEqual(r.isError, true, JSON.stringify(r).slice(0, 800));
      assert.strictEqual((r._meta || {})['countinghouse/code'], 'SENTRY_REFUSED', JSON.stringify(r).slice(0, 800));
      assert.deepStrictEqual(tools('sentry'), ['find_organizations', 'search_issues']);
      assert.deepStrictEqual([tools('linear'), tools('github')], [[], []]);
    });

  } finally {
    await stop(rt);
    for (const s of Object.values(standIns)) await closeStandIn(s);
    fs.rmSync(home, {recursive: true, force: true});
  }
});


test('a read-only Linear key: the save is refused with 403, the answer gives drafts and says so once', {timeout: 300000}, () => own({}, async (rt, standIns, home) => {
  // its own runtime: the Linear part keeps a refusal for scope for as long as its worker runs
  const {tools, ordered, noErrors} = callsOf(standIns);
  setStore(home, aged());
  const [NEW, MATCHED] = ['ACME-API-5', 'ACME-API-6'];
  standIns.sentry.route = async (tool, args) => {
    if (tool === 'find_organizations') return SENTRY.orgs();
    if (tool === 'search_issues') return SENTRY.search([SENTRY.item(NEW, {title: 'TypeError: boom 5'}), SENTRY.item(MATCHED, {title: 'RangeError: page 6'})]);
    return SENTRY.details(args.issueId);
  };
  const holder = A.listItem({id: 'ENG-2', uuid: A.uuidOf(2), title: 'RangeError: page 6', url: 'https://linear.app/acme-example/issue/ENG-2/rangeerror-page-6',
    description: `Sentry issue: [${linkOf(MATCHED)}](<${linkOf(MATCHED)}>)`, createdAt: iso(Date.now() - 48 * HOUR)});
  // Linear's refusal of a key without write access, as its server gives it
  const forbidden = () => ({isError: true, content: [{type: 'text', text: JSON.stringify({status: 403, message: 'a stand-in refusal'})}]});
  standIns.linear.route = async (tool, args) => {
    if (tool === 'get_team') return A.getTeamAnswer();
    if (tool === 'list_issues') return A.listIssuesAnswer(args.query === quoted(MATCHED) ? [holder] : []);
    if (tool === 'get_issue') return A.getIssueAnswer(holder);
    if (tool === 'list_comments') return A.listCommentsAnswer([]);
    if (tool === 'save_issue' || tool === 'save_comment') return forbidden();
    throw new Error(`no ${tool} call is expected`);
  };
  const r = await rt.run({projects: [PROJECT], file: [NEW, MATCHED]});
  assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
  const out = r.structuredContent;
  // the first write is refused for the key's scope, said once; writing stops, and the rest is drafted untried
  assert.deepStrictEqual(out.failed.map(({text, ...f}) => f), [{shortId: NEW, kind: 'create', why: 'scope'}]);
  assert.deepStrictEqual(out.drafted.map(({text, ...d}) => d), [{shortId: MATCHED, why: 'stopped'}]);
  assert.deepStrictEqual([out.summary, out.failed[0].text, out.drafted[0].text], [
    '2 Sentry issues in the window, most frequent first: 1 with a Linear issue (a comment drafted); 1 with none (not written).',
    'This Linear key can\'t create issues or comments, so this issue and the rest of the run are drafts.',
    'Drafted: writing stopped earlier in this run (see above).']);
  assert.strictEqual(JSON.stringify(out).split(out.failed[0].text).length - 1, 1, 'the scope line is said once');
  for (const k of ['written', 'mayHaveBeenMade', 'writtenEarlier']) assert.deepStrictEqual(out[k], [], k);
  for (const id of [NEW, MATCHED]) {
    const i = out.issues.find((x) => x.shortId === id);
    assert.ok(i != null && i.draft != null && JSON.stringify(i.draft).includes(linkOf(id)), `${id}: ${JSON.stringify(i)}`);
  }
  // Linear: the reads, then the create's checks and its save, refused; no comment is tried
  ordered('linear', [['get_team', 'ENG'], [['list_issues', quoted(NEW)], ['list_issues', quoted(MATCHED)]], ['list_issues', `${NEW} TypeError`],
    ['get_team', 'ENG'], ['list_issues', quoted(NEW)], ['list_issues', 'createdAt'], ['save_issue', null]]);
  assert.deepStrictEqual(tools('github'), []);
  noErrors();
  // a refused save leaves no intent open and no record
  const st = storeOf(home);
  assert.deepStrictEqual([st.intents, st.made], [[], []]);
}));

test('a key Linear doesn\'t accept: the run ends before any write, and the answer names the key as a possible cause', {timeout: 300000}, () => own({}, async (rt, standIns) => {
  standIns.sentry.route = async (tool, args) => {
    if (tool === 'find_organizations') return SENTRY.orgs();
    if (tool === 'search_issues') return SENTRY.search([SENTRY.item('ACME-API-8', {title: 'TypeError: boom 8'})]);
    return SENTRY.details(args.issueId);
  };
  standIns.linear.keyRefused = true;
  const r = await rt.run({projects: [PROJECT]});
  assert.strictEqual(r.isError, true, JSON.stringify(r).slice(0, 800));
  assert.deepStrictEqual(r.content.map((c) => c.text), ['LINEAR_UNREACHED: Nothing was written. Linear couldn\'t be reached, or it didn\'t accept your key, so the team in your settings wasn\'t looked up. '
    + 'Check that your Linear key isn\'t mistyped or revoked. If it\'s right, try again later.']);
  assert.deepStrictEqual([r._meta['countinghouse/code'], r._meta['countinghouse/kind']], ['LINEAR_UNREACHED', 'module']);
  assert.deepStrictEqual([standIns.linear.calls, standIns.github.calls], [[], []]);
}));

test('no Linear key: the run ends with an error, and Linear is not called', {timeout: 300000}, () => own({
  credentials: ['sentry', 'github']
}, async (rt, standIns) => {
  standIns.sentry.route = async (tool, args) => {
    if (tool === 'find_organizations') return SENTRY.orgs();
    if (tool === 'search_issues') return SENTRY.search([SENTRY.item('ACME-API-7', {title: 'TypeError: boom 7'})]);
    return SENTRY.details(args.issueId);
  };
  const r = await rt.run({projects: [PROJECT]});
  // Sentry is read, nothing reaches Linear or GitHub (the answer's words are not checked here)
  assert.strictEqual(r.isError, true, JSON.stringify(r).slice(0, 800));
  assert.deepStrictEqual(Object.fromEntries(Object.entries(standIns).map(([n, s]) => [n, s.calls.map((c) => c.tool)])),
    {sentry: ['find_organizations', 'search_issues', 'get_issue_details'], linear: [], github: []});
}));

test('a part not installed', {timeout: 300000}, () => own({omit: ['ch-step-issue-report']}, async (rt, standIns) => {
  // the scenario is refused at load, in the runtime's own words for a missing part, and is not offered
  const {CODES} = require(path.join(RUNTIME, 'lib', 'error-catalogue.js'));
  const line = rt.err.split('\n').find((l) => l.includes(CODES.PART_MISSING.en));
  assert.ok(line != null && line.includes(`${PKG.name} calls ch-step-issue-report`), rt.err.slice(-3000));
  assert.ok(!rt.tools.includes('sentry_to_linear'), JSON.stringify(rt.tools));
  for (const s of Object.values(standIns)) assert.deepStrictEqual(s.calls, []);
}));

test('a remote tool the part does not declare', {timeout: 300000}, () => own({
  edit: (packs) => {
    const f = path.join(packs, 'ch-access-linear', 'lib', 'tools.js');
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(text.includes("createIssue: {tool: 'save_issue'"), 'the copy names save_issue for createIssue');
    fs.writeFileSync(f, text.replace("createIssue: {tool: 'save_issue'", "createIssue: {tool: 'update_issue'"));
  }
}, async (rt, standIns, home) => {
  setStore(home, aged());
  standIns.sentry.route = async (tool, args) => {
    if (tool === 'find_organizations') return SENTRY.orgs();
    if (tool === 'search_issues') return SENTRY.search([SENTRY.item('ACME-API-8', {title: 'TypeError: boom 8'})]);
    return SENTRY.details(args.issueId);
  };
  standIns.linear.route = async (tool) => {
    if (tool === 'get_team') return A.getTeamAnswer();
    if (tool === 'list_issues') return A.listIssuesAnswer([]);
    throw new Error(`no ${tool} call is expected`);
  };
  const r = await rt.run({projects: [PROJECT], file: ['ACME-API-8']});
  // the runtime refuses the undeclared tool before any request: the reads reach Linear, the write does not
  assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
  assert.deepStrictEqual(standIns.linear.calls.map((c) => c.tool), ['get_team', 'list_issues', 'list_issues', 'get_team', 'list_issues', 'list_issues']);
  assert.deepStrictEqual(standIns.github.calls, []);
  const out = r.structuredContent;
  assert.deepStrictEqual(out.written, []);
  assert.deepStrictEqual([...out.failed, ...out.mayHaveBeenMade].map((x) => [x.shortId, x.kind]), [['ACME-API-8', 'create']]);
  // no record of a create; the open intent keeps a later run from creating it again
  const st = storeOf(home);
  assert.deepStrictEqual(st.made, []);
  assert.deepStrictEqual(st.intents.map((i) => [i.key, i.kind]), [[`${ORG}/ACME-API-8`, 'create']]);
}));

// Under --moduleSettings a part whose required setting is unset is refused at load, and the scenario with it; under
// a settings file, as a launcher starts the runtime, the part loads and the call is refused before anything runs.
test('a required setting unset, under a settings file: the call is refused before any part or remote is called', {timeout: 300000}, () => own({
  file: {'@countinghouse/ch-access-sentry': {sentryOrg: ORG}}
}, async (rt, standIns) => {
  assert.ok(rt.tools.includes('sentry_to_linear'), JSON.stringify(rt.tools));
  const r = await rt.run({projects: [PROJECT]});
  assert.strictEqual(r.isError, true, JSON.stringify(r).slice(0, 800));
  assert.strictEqual((r._meta || {})['countinghouse/code'], 'SETTING_REQUIRED', JSON.stringify(r).slice(0, 800));
  for (const st of Object.values(standIns)) assert.deepStrictEqual(st.calls, []);
  // the runtime's own count: one call, refused, and no call from it to a part or a remote
  const u = (await rt.call('countinghouse_usage_report', {})).structuredContent;
  assert.deepStrictEqual([u.totals.calls, u.totals.serverCalls, u.profile.errors.calls], [1, 0, {SETTING_REQUIRED: 1}]);
}));

// GitHub is the scenario's one optional part: with a repository set for the project and no GitHub key, the runtime
// loads the part with its remote off, no call reaches GitHub's server, and the scenario reads the refusal as no key: it
// writes as before and says once that no commit was checked
// sentryOrg is optional: unset, ch-access-sentry reads the only organization its key sees, from the one org call
test('sentryOrg unset, one organization seen: it is read, from the same calls as with the setting', {timeout: 300000}, () => own({
  file: {'@countinghouse/ch-access-linear': {linearTeam: 'ENG'}}
}, async (rt, standIns) => {
  standIns.sentry.route = async (tool) => (tool === 'find_organizations' ? SENTRY.orgs() : SENTRY.search([]));
  standIns.linear.route = async () => A.getTeamAnswer();
  const r = await rt.run({projects: [PROJECT]});
  assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
  assert.strictEqual(r.structuredContent.summary, 'Sentry returned no unresolved issue in the window for the projects asked. If you expected some, check the project names, and that your Sentry key\'s user is a member of those projects.');
  assert.deepStrictEqual(standIns.sentry.calls.map((c) => [c.tool, c.args]), [
    ['find_organizations', {}],
    ['search_issues', {organizationSlug: ORG, regionUrl: 'https://us.sentry.io', query: `is:unresolved project:${PROJECT} lastSeen:-7d`, limit: 11, sort: 'freq', period: '7d'}]]);
}));

// several seen: the part's refusal reaches the caller as its answer, naming only the slug-shaped names it put in
test('sentryOrg unset, several organizations seen: the part\'s refusal reaches the caller, and nothing else is called', {timeout: 300000}, () => own({
  file: {'@countinghouse/ch-access-linear': {linearTeam: 'ENG'}}
}, async (rt, standIns) => {
  const UNSHOWN = 'Not A Slug Example Org';
  const org = (slug) => ({slug, regionUrl: 'https://us.sentry.io', webUrl: `https://${slug}.sentry.io`});
  standIns.sentry.route = async (tool) => (tool === 'find_organizations'
    ? structured({organizations: [org(ORG), org('beta-example'), {...org('x'), slug: UNSHOWN}], hasMore: false, nextCursor: null}) : assert.fail(tool));
  const r = await rt.run({projects: [PROJECT]});
  assert.strictEqual(r.isError, true, JSON.stringify(r).slice(0, 800));
  assert.strictEqual((r._meta || {})['countinghouse/code'], 'ORG_NOT_CHOSEN', JSON.stringify(r).slice(0, 800));
  const text = r.content.map((c) => c.text).join('\n');
  assert.ok(text.includes(`(\`${ORG}\`, \`beta-example\` and 1 more), so none was picked.`), text);
  assert.ok(!JSON.stringify(r).includes(UNSHOWN), JSON.stringify(r).slice(0, 800));
  assert.deepStrictEqual(Object.fromEntries(Object.entries(standIns).map(([n, s]) => [n, s.calls.map((c) => [c.tool, c.args])])),
    {sentry: [['find_organizations', {}]], linear: [], github: []});
}));

test('no GitHub key, with a repository set: no commit is checked, the run says so once, and the issue is still written', {timeout: 300000}, () => own({
  credentials: ['sentry', 'linear'],
  settings: {[PKG.name]: {githubRepos: `${PROJECT}=${ORG}/api`}}
}, async (rt, standIns, home) => {
  const {ordered, noErrors} = callsOf(standIns);
  setStore(home, aged());
  const NEW = 'ACME-API-9';
  standIns.sentry.route = async (tool, args) => {
    if (tool === 'find_organizations') return SENTRY.orgs();
    if (tool === 'search_issues') return SENTRY.search([SENTRY.item(NEW, {title: 'TypeError: boom 9'})]);
    return SENTRY.details(args.issueId);
  };
  standIns.linear.route = async (tool, args) => {
    if (tool === 'get_team') return A.getTeamAnswer();
    if (tool === 'list_issues') return A.listIssuesAnswer([]);
    if (tool === 'save_issue') return A.saveIssueAnswer({id: 'ENG-9', uuid: A.uuidOf(9), title: args.title, description: args.description,
      url: 'https://linear.app/acme-example/issue/ENG-9/sentry-acme-api-9-typeerror-boom-9'});
    throw new Error(`no ${tool} call is expected`);
  };
  const r = await rt.run({projects: [PROJECT], file: ['ACME-API-9']});
  assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
  const out = r.structuredContent;
  // the issue is written as before
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind, w.identifier]), [[NEW, 'create', 'ENG-9']]);
  for (const k of ['failed', 'mayHaveBeenMade', 'drafted']) assert.deepStrictEqual(out[k], [], k);
  // GitHub is off for the run: said once, at the end of the summary, and nothing about commits on the issue
  const line = 'No commit was checked in this run (no GitHub token).';
  assert.ok(out.summary.endsWith(` ${line}`), out.summary);
  assert.strictEqual(JSON.stringify(out).split(line).length - 1, 1, 'the line is said once');
  assert.deepStrictEqual(out.issues.map((i) => i.github), [{state: 'off'}]);
  const sent = standIns.linear.calls.find((c) => c.tool === 'save_issue').args.description;
  assert.ok(!/commit/i.test(sent) && !/commit/i.test(out.issues[0].draft.body), sent);
  // no GitHub call reaches its server; Sentry and Linear as for any new issue
  assert.deepStrictEqual(standIns.github.calls, []);
  ordered('sentry', [['find_organizations', ORG], ['search_issues', `is:unresolved project:${PROJECT} lastSeen:-7d`], ['get_issue_details', NEW]]);
  ordered('linear', [['get_team', 'ENG'], ['list_issues', quoted(NEW)], ['list_issues', `${NEW} TypeError`],
    ['get_team', 'ENG'], ['list_issues', quoted(NEW)], ['list_issues', 'createdAt'], ['save_issue', null]]);
  noErrors();
}));

// GitHub's key not allowed for the module's calls (here none is set up, and --remoteCredentials doesn't name GitHub's
// variable): the runtime refuses each GitHub call as not allowed, and the run and each new issue say so, never the
// no-token line.
test('no GitHub key allowed for its calls, with a repository set: no commit is checked, the run and the issue say why, and the issue is still written', {timeout: 300000}, () => own({
  credentials: ['sentry', 'linear'],
  allowed: ['sentry', 'linear'],
  settings: {[PKG.name]: {githubRepos: `${PROJECT}=${ORG}/api`}}
}, async (rt, standIns, home) => {
  const {noErrors} = callsOf(standIns);
  setStore(home, aged());
  const NEW = 'ACME-API-10';
  standIns.sentry.route = async (tool, args) => {
    if (tool === 'find_organizations') return SENTRY.orgs();
    if (tool === 'search_issues') return SENTRY.search([SENTRY.item(NEW, {title: 'TypeError: boom 10'})]);
    return SENTRY.details(args.issueId);
  };
  standIns.linear.route = async (tool, args) => {
    if (tool === 'get_team') return A.getTeamAnswer();
    if (tool === 'list_issues') return A.listIssuesAnswer([]);
    if (tool === 'save_issue') return A.saveIssueAnswer({id: 'ENG-10', uuid: A.uuidOf(10), title: args.title, description: args.description,
      url: 'https://linear.app/acme-example/issue/ENG-10/sentry-acme-api-10-typeerror-boom-10'});
    throw new Error(`no ${tool} call is expected`);
  };
  const r = await rt.run({projects: [PROJECT], file: ['ACME-API-10']});
  assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
  const out = r.structuredContent;
  assert.deepStrictEqual(out.written.map((w) => [w.shortId, w.kind, w.identifier]), [[NEW, 'create', 'ENG-10']]);
  const runLine = 'No commit was checked in this run: no GitHub key is allowed for these calls (none is set up for them, or the one set up is '
    + 'for something else); countinghouse\'s log, from when the module loaded, says which.';
  const issueLine = 'No commit was checked: no GitHub key is allowed for this run\'s calls (countinghouse\'s log says why).';
  assert.ok(out.summary.endsWith(` ${runLine}`), out.summary);
  assert.strictEqual(out.summary.split(runLine).length - 1, 1, 'the run line is said once');
  assert.ok(!JSON.stringify(out).includes('no GitHub token'), 'never the no-token line');
  assert.deepStrictEqual(out.issues.map((i) => [i.github, i.ci]), [[{state: 'notAllowed'}, {state: 'notAllowed'}]]);
  const sent = standIns.linear.calls.find((c) => c.tool === 'save_issue').args.description;
  for (const body of [sent, out.issues[0].draft.body]) {
    const lines = body.split('\n');
    assert.strictEqual(lines.filter((l) => l === issueLine).length, 1, body);
    assert.ok(!lines.some((l) => /could be checked|looked up|The last commit|\bCI\b/.test(l)), body);
  }
  // no GitHub call reaches its server
  assert.deepStrictEqual(standIns.github.calls, []);
  noErrors();
}));

// GitHub's status crosses the hop from the GitHub part to the scenario: its commit list answers an unknown commit with
// 422 (no commit found: the commit isn't the repository's) or 404 (the commit, or a repository the token can't see),
// and only the 422 is said as notInRepo. Each release is a full commit sha with no run among those listed; no frame,
// so no file's commits are asked.
test('CI on a release\'s commit with no run listed: GitHub\'s 422 is notInRepo, its 404 unread', {timeout: 300000}, () => own({
  settings: {[PKG.name]: {githubRepos: `${PROJECT}=${ORG}/api`}}
}, async (rt, standIns, home) => {
  const {noErrors} = callsOf(standIns);
  setStore(home, aged());
  const [GONE, HIDDEN] = ['ACME-API-11', 'ACME-API-12'];
  const SHA = {[GONE]: '1'.repeat(40), [HIDDEN]: '2'.repeat(40)};
  standIns.sentry.route = async (tool, args) => {
    if (tool === 'find_organizations') return SENTRY.orgs();
    if (tool === 'search_issues') return SENTRY.search([SENTRY.item(GONE, {title: 'TypeError: boom 11'}), SENTRY.item(HIDDEN, {title: 'TypeError: boom 12'})]);
    return structured({issue: {shortId: args.issueId, firstSeen: FIRST_SEEN}, event: {tags: [{key: 'level', value: 'error'}, {key: 'release', value: SHA[args.issueId]}],
      exceptions: [{stacktrace: {frames: []}}]}});
  };
  let made = 0;
  standIns.linear.route = async (tool, args) => {
    if (tool === 'get_team') return A.getTeamAnswer();
    if (tool === 'list_issues') return A.listIssuesAnswer([]);
    if (tool === 'save_issue') { made += 1; return A.saveIssueAnswer({id: `ENG-${20 + made}`, uuid: A.uuidOf(20 + made), title: args.title, description: args.description,
      url: `https://linear.app/acme-example/issue/ENG-${20 + made}/sentry`}); }
    throw new Error(`no ${tool} call is expected`);
  };
  // (GitHub's client's refusal text: "GET <url>: <status> <message> []")
  const refused = (status, message, sha) => ({isError: true, content: [{type: 'text',
    text: `failed to list commits: GET https://api.github.invalid/repos/${ORG}/api/commits?per_page=1&sha=${sha}: ${status} ${message} []`}]});
  standIns.github.route = async (tool, args) => {
    if (tool === 'actions_list' && args.method === 'list_workflow_runs') return {content: [{type: 'text', text: JSON.stringify({total_count: 0, workflow_runs: []})}]};
    if (tool === 'list_commits' && args.sha === SHA[GONE]) return refused(422, `No commit found for SHA: ${args.sha}`, args.sha);
    if (tool === 'list_commits' && args.sha === SHA[HIDDEN]) return refused(404, 'Not Found', args.sha);
    throw new Error(`no ${tool} call is expected`);
  };
  const r = await rt.run({projects: [PROJECT], file: ['ACME-API-11', 'ACME-API-12']});
  assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
  const out = r.structuredContent;
  const ciOf = (id) => out.issues.find((i) => i.shortId === id).ci;
  assert.deepStrictEqual(ciOf(GONE), {state: 'notInRepo', repo: `${ORG}/api`, commit: SHA[GONE]});
  assert.deepStrictEqual(ciOf(HIDDEN), {state: 'unread', repo: `${ORG}/api`, commit: SHA[HIDDEN]});
  const sent = standIns.linear.calls.filter((c) => c.tool === 'save_issue').map((c) => c.args.description).join('\n');
  assert.ok(sent.includes(`The latest event is from release \`1111111\`; it isn't a commit of \`${ORG}/api\`.`), sent);
  assert.ok(sent.includes('The latest event is from release `2222222`; CI on that commit couldn\'t be checked.'), sent);
  // one listing for the repository, one commit check for each commit
  assert.deepStrictEqual(standIns.github.calls.map((c) => [c.tool, c.args.method || c.args.sha]).sort(),
    [['actions_list', 'list_workflow_runs'], ['list_commits', SHA[GONE]], ['list_commits', SHA[HIDDEN]]].sort());
  noErrors();
}));

test('the look in a real runtime: listed as read-only, it reads Linear and never writes, and leaves the store as it was', {timeout: 300000}, () => own({}, async (rt, standIns, home) => {
  const {tools, noErrors} = callsOf(standIns);
  const [NEW, MATCHED, STARTED] = ['ACME-API-5', 'ACME-API-6', 'ACME-API-7'];
  // a store kept a day, holding one create started by an earlier call and not known to have finished
  setStore(home, {...aged(), intents: [{key: `${ORG}/${STARTED}`, kind: 'create', team: A.TEAM_ID, issueId: null, startedAt: Date.now() - 60000}]});
  const before = fs.readFileSync(storeFile(home));
  const listed = rt.listed.find((x) => x.name === 'sentry_to_linear_lookup');
  assert.ok(listed != null, `listed: ${rt.tools}`);
  assert.deepStrictEqual(listed.annotations, {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true});
  standIns.sentry.route = async (tool, args) => {
    if (tool === 'find_organizations') return SENTRY.orgs();
    if (tool === 'search_issues') return SENTRY.search([SENTRY.item(NEW, {title: 'TypeError: boom 5'}), SENTRY.item(MATCHED, {title: 'RangeError: page 6'}),
      SENTRY.item(STARTED, {title: 'SyntaxError: token 7'})]);
    return SENTRY.details(args.issueId);
  };
  const holder = A.listItem({id: 'ENG-2', uuid: A.uuidOf(2), title: 'RangeError: page 6', url: 'https://linear.app/acme-example/issue/ENG-2/rangeerror-page-6',
    description: `Sentry issue: [${linkOf(MATCHED)}](<${linkOf(MATCHED)}>)`, createdAt: iso(Date.now() - 48 * HOUR)});
  // Linear's reads only: any other tool fails the test through the stand-in's errors
  const READS = ['get_team', 'list_issues', 'get_issue', 'list_comments'];
  standIns.linear.route = async (tool, args) => {
    if (tool === 'get_team') return A.getTeamAnswer();
    if (tool === 'list_issues') return A.listIssuesAnswer(args.query === quoted(MATCHED) ? [holder] : []);
    throw new Error(`no ${tool} call is expected`);
  };
  for (const n of [1, 2]) {
    const r = await rt.call('sentry_to_linear_lookup', {projects: [PROJECT]});
    assert.strictEqual(r.isError, false, JSON.stringify(r).slice(0, 800));
    const out = r.structuredContent;
    const of = (id) => out.issues.find((x) => x.shortId === id);
    assert.deepStrictEqual([of(NEW).filed, of(MATCHED).filed.answer, of(MATCHED).filed.linear.id, of(STARTED).filed], [{answer: 'no'}, 'yes', 'ENG-2', {answer: 'no'}], `look ${n}`);
    assert.deepStrictEqual(out.issues.map((x) => [x.shortId, x.writeNotFinished]).sort(), [[NEW, false], [MATCHED, false], [STARTED, true]], `look ${n}`);
    assert.strictEqual(out.writesUnread, false, `look ${n}`);
    for (const s of [`${MATCHED}: filed as ENG-2.`, `${NEW}: not filed.`, `${STARTED}: not filed. A write from this machine for it isn't known to have finished.`,
      `Nobody found for ${NEW}, ${MATCHED} and ${STARTED}: the githubRepos setting names no repository for ${PROJECT}; set it with ch-local's \`settings set ch-pack-sentry-to-linear.githubRepos\` command, in your own terminal; the setting holds every project's repository in one value.`]) {
      assert.ok(out.summary.includes(s), `look ${n}: ${out.summary}`);
    }
    assert.ok(tools('linear').every((x) => READS.includes(x)), `look ${n}: ${tools('linear')}`);
  }
  assert.deepStrictEqual(tools('github'), []);
  noErrors();
  // the store: the same bytes, and no lock left
  assert.ok(fs.readFileSync(storeFile(home)).equals(before), 'the store is as it was');
  assert.ok(!fs.existsSync(path.join(dataOf(home), 'store.lock')), 'no lock is left');
}));
