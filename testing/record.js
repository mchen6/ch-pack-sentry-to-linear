'use strict';
// The recorder for pack 2's recorded replay. It wraps a remote's live answer function (the stand-in's
// `(tool, args, n) => answer`) and keeps each call in memory; write(dir) makes the set safe to keep in a public
// repository and writes it, or refuses it and writes nothing:
//   const r = makeRecorder({secrets, org, workspace, teamKey, freeText});
//   makeStandIn({linear: r.wrap('linear', liveLinear), sentry: r.wrap('sentry', liveSentry), clock, ...});
//   ... one run ...
//   r.write(dir, {at, input, settings});   // throws RecordingRefused, naming the file and the check, before any file
//   r.rewrite(v)                           // v with the recording's renames (to compare a replay's answer with the live one)
// It records Linear and Sentry, the remotes testing/stand-in.js serves.
// What write keeps of each answer, before any check (fail closed: a field of another shape than KEEP expects refuses
// the set, never passes as it came):
// - only the fields the parts read (KEEP below, from ch-access-linear's and ch-access-sentry's own reads); every other
//   field is dropped, createdBy, createdById, a comment's author and gitBranchName among them. A field kept as it is
//   must be a string, a number, a boolean or null. Of an isError answer, only its `status`. Of a Sentry event's tags,
//   only `level` and `release` (the two the part reads), with a value of the shape the part reads or none. A frame's
//   absPath is read only for whether it is there, so its value is replaced;
// - names and ids made consistent and fictional, in the answers and the arguments: the Sentry org's slug becomes
//   acme-example, any other org find_organizations lists other-example-<n>, the Linear workspace acme-example, the
//   team's key ENG (the repository's fictional names), every uuid a made one, every page cursor cursor-<n>, a Linear issue url's title slug `fixture`, and
//   every Sentry assignee a made name of the same shape (personOf), also where a free-text field quotes it. A slug is
//   renamed only as a whole (never inside a longer slug), and each one renamed must be at least MIN_NAME long.
// Then the checks: no value from `secrets` (before the renames and after) and no credential's shape; no dropped field's
// name; no org, workspace, team key or uuid as it was; a url only of a Linear issue's or a Sentry issue's shape; and
// every free-text value (FREE: titles, descriptions, bodies, culprits, frames' files and functions, project slugs)
// accepted by `freeText(value, where)`, which the caller gives: the fixture app's own text and the drafts made from it.
// A freeText that throws refuses the set. A refusal names the file and the check, never the value. The calls stay in
// memory until write; nothing else is written.
const fs = require('node:fs');
const path = require('node:path');

class RecordingRefused extends Error {
  constructor(file, check) {
    super(`recording refused: ${file}: ${check}`);
    this.file = file;
    this.check = check;
  }
}
class OtherShape extends Error {
  constructor(where) { super(where); this.where = where; }
}

// A field kept as a primitive: true. A nested object: its own KEEP. A list: [the KEEP of each item]. 'present': only
// whether it is there. 'tags': a Sentry event's tags.
const ITEM = {id: true, uuid: true, title: true, description: true, url: true, teamId: true, statusType: true,
  createdAt: true, archivedAt: true, completedAt: true, canceledAt: true, attachments: [{url: true}]};
const PAGE = (key, item) => ({[key]: [item], hasNextPage: true, cursor: true});
const KEEP = {
  linear: {
    get_team: {id: true, key: true},
    list_issues: PAGE('issues', ITEM),
    get_issue: ITEM,
    list_comments: PAGE('comments', {id: true, body: true, createdAt: true}),
    save_issue: ITEM,
    save_comment: {id: true}
  },
  sentry: {
    find_organizations: {organizations: [{slug: true, regionUrl: true, webUrl: true}], hasMore: true, nextCursor: true},
    search_issues: {issues: [{shortId: true, projectSlug: true, title: true, culprit: true, occurrences: true,
      usersImpacted: true, firstSeen: true, lastSeen: true, assignedTo: true}]},
    get_issue_details: {issue: {shortId: true}, event: {tags: 'tags', exceptions: [{stacktrace: {frames: [{filename: true,
      absPath: 'present', function: true, lineNo: true, inApp: true}]}}]}}
  }
};
// the tags the part reads, each kept only with a value of the shape it reads (else 'removed', which it reads as none)
const TAGS = {level: /^[a-z]{1,16}$/, release: /^[0-9a-f]{40}$/};
// Free text, by field name: checked by the caller's freeText, and a string or null only.
const FREE = new Set(['title', 'description', 'body', 'culprit', 'filename', 'function', 'projectSlug']);
// The fields the recorder drops that a check refuses by name, should any come back.
const DROPPED = ['createdBy', 'createdById', 'author', 'gitBranchName'];
const MIN_NAME = 4;
// the made names, the repository's fictional ones (a name recorded must not already be its made one)
const MADE = {org: 'acme-example', workspace: 'acme-example', teamKey: 'ENG'};

const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPrimitive = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

function pick(value, keep, where) {
  if (keep === true) {
    if (!isPrimitive(value)) throw new OtherShape(where);
    return value;
  }
  if (keep === 'present') return value == null ? value : 'removed';
  if (keep === 'tags') {
    if (value == null) return value;
    if (!Array.isArray(value)) throw new OtherShape(where);
    return value.filter((t) => isObject(t) && own(TAGS, t.key)).map((t) => ({key: t.key, value: typeof t.value === 'string' && TAGS[t.key].test(t.value) ? t.value : 'removed'}));
  }
  if (value == null) return value;
  if (Array.isArray(keep)) {
    if (!Array.isArray(value)) throw new OtherShape(where);
    return value.map((v, i) => pick(v, keep[0], `${where}[${i}]`));
  }
  if (!isObject(value)) throw new OtherShape(where);
  const out = {};
  for (const k of Object.keys(keep)) if (own(value, k)) out[k] = pick(value[k], keep[k], `${where}.${k}`);
  return out;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const MADE_UUID = /^00000000-0000-4000-a000-\d{12}$/;
// A credential's shape: a Linear, Sentry or GitHub token, a bearer value, or a url carrying a user (a DSN's key).
const SHAPES = [/lin_(api|oauth)_[A-Za-z0-9]{8,}/, /sntr[ysu]_[A-Za-z0-9_=+/-]{8,}/, /gh[pousr]_[A-Za-z0-9]{16,}/, /github_pat_[A-Za-z0-9_]{8,}/,
  /bearer\s+[A-Za-z0-9._~+/=-]{8,}/i, /[a-z][a-z0-9+.-]*:\/\/[^/\s:@"]+(:[^/\s@"]*)?@/i];
// The urls a recording may hold, once renamed: a Linear issue's (title slug replaced) and a Sentry issue's link.
const LINEAR_URL = /^https:\/\/linear\.app\/([^/]+)\/issue\/([A-Za-z0-9]+-\d+)\/([^/?#]+)$/;
const URL_SHAPES = [/^https:\/\/linear\.app\/acme-example\/issue\/[A-Za-z0-9]+-\d+(\/fixture)?$/, /^https:\/\/acme-example\.sentry\.io\/issues\/[A-Za-z0-9-]+$/];

// A made name of the same shape as the one it replaces, as the draft tells them apart (lib/issue-report.js shows a
// login, and a full name only when asked): a login stays a login, an email an email, anything else a name with a space.
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,38}$/;
const personOf = (v, n) => (LOGIN.test(v) ? `person-${n}` : v.includes('@') ? `person-${n}@example.invalid` : `Example Person ${n}`);

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// a slug or name as a whole: not inside a longer slug (letters, digits, '_' and '-' around it)
const whole = (s, flags = '') => new RegExp(`(?<![A-Za-z0-9_-])${escape(s)}(?![A-Za-z0-9_-])`, flags);

function makeRecorder({secrets = [], org, workspace = null, teamKey = null, freeText} = {}) {
  if (!Array.isArray(secrets) || !secrets.every((s) => typeof s === 'string')) throw new TypeError('makeRecorder: secrets is a list of strings');
  secrets.forEach((s, i) => { if (s.length < 8) throw new TypeError(`makeRecorder: secret ${i} is under 8 characters, too short to look for`); });
  if (typeof org !== 'string' || org.length < MIN_NAME) throw new TypeError(`makeRecorder: org is the Sentry org's slug, at least ${MIN_NAME} long`);
  if (workspace !== null && (typeof workspace !== 'string' || workspace.length < MIN_NAME)) throw new TypeError(`makeRecorder: workspace is the Linear workspace's slug, at least ${MIN_NAME} long`);
  if (teamKey !== null && (typeof teamKey !== 'string' || teamKey === '')) throw new TypeError('makeRecorder: teamKey is the Linear team\'s key');
  for (const [k, v] of [['org', org], ['workspace', workspace], ['teamKey', teamKey]]) if (v === MADE[k]) throw new TypeError(`makeRecorder: ${k} is already its made name; record from a workspace with other names`);
  if (typeof freeText !== 'function') throw new TypeError('makeRecorder: freeText is a function (value, where) -> boolean');
  const calls = [];
  const wrap = (remote, live) => async (tool, args, n) => {
    const entry = {remote, tool, args, result: undefined, transport: false};
    calls.push(entry);
    let answer;
    try {
      answer = await live(tool, args, n);
    } catch (e) {
      entry.transport = true;
      throw e;
    }
    if (answer instanceof Error) entry.transport = true;
    else entry.result = answer;
    return answer;
  };

  // The renames: the same name, uuid or cursor always becomes the same made one. `names` and `people` are filled from
  // every answer before anything is renamed (learn), so a text earlier in the run gets the same made name.
  const uuids = new Map();
  const people = new Map();
  const cursors = new Map();
  const names = [[org, MADE.org]];
  if (workspace != null) names.push([workspace, MADE.workspace]);
  const keyRe = teamKey == null ? null : new RegExp(`\\b${escape(teamKey)}(?=-\\d|\\b)`, 'g');
  const text = (s, key) => {
    let t = s;
    for (const [from, to] of names) t = t.replace(whole(from, 'g'), to);
    // an assignee's name, wherever a free-text field quotes it
    if (FREE.has(key)) for (const [from, to] of people) t = t.replace(whole(from, 'g'), to);
    if (keyRe != null) t = t.replace(keyRe, MADE.teamKey);
    t = t.replace(UUID, (u) => {
      const k = u.toLowerCase();
      if (!uuids.has(k)) uuids.set(k, `00000000-0000-4000-a000-${String(uuids.size + 1).padStart(12, '0')}`);
      return uuids.get(k);
    });
    if (key === 'url') { const m = LINEAR_URL.exec(t); if (m != null) t = `https://linear.app/${m[1]}/issue/${m[2]}/fixture`; }
    return t;
  };
  const deep = (v, key) => {
    if (typeof v === 'string') {
      if (key === 'assignedTo') return people.has(v) ? people.get(v) : text(v, key);
      if (key === 'cursor' || key === 'nextCursor') {
        if (!cursors.has(v)) cursors.set(v, `cursor-${cursors.size + 1}`);
        return cursors.get(v);
      }
      return text(v, key);
    }
    if (Array.isArray(v)) return v.map((x) => deep(x, key));
    if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, k)]));
    return v;
  };
  const learn = (kept) => {
    for (const {c, body} of kept) {
      if (c.remote === 'sentry' && c.tool === 'find_organizations' && isObject(body) && Array.isArray(body.organizations)) {
        for (const o of body.organizations) {
          if (!isObject(o) || typeof o.slug !== 'string' || o.slug === org || names.some(([from]) => from === o.slug)) continue;
          names.push([o.slug, `other-example-${names.length}`]);
        }
      }
      if (c.remote === 'sentry' && c.tool === 'search_issues' && isObject(body) && Array.isArray(body.issues)) {
        for (const i of body.issues) if (isObject(i) && typeof i.assignedTo === 'string' && !people.has(i.assignedTo)) people.set(i.assignedTo, personOf(i.assignedTo, people.size + 1));
      }
    }
  };

  function write(dir, run = {}) {
    // 1. keep: the fields the parts read, each of the shape KEEP expects
    const kept = calls.map((c, i) => {
      const file = `${String(i + 1).padStart(3, '0')}-${c.remote}-${c.tool}.json`;
      const keep = own(KEEP, c.remote) && own(KEEP[c.remote], c.tool) ? KEEP[c.remote][c.tool] : null;
      if (keep == null) throw new RecordingRefused(file, 'a tool outside the recorder\'s table');
      let body;
      let isError = false;
      if (!c.transport) {
        const r = c.result;
        isError = isObject(r) && r.isError === true;
        const raw = bodyOf(c.remote, r);
        if (isError) body = {status: isObject(raw) && Number.isInteger(raw.status) ? raw.status : null};
        else if (raw !== undefined) {
          try { body = pick(raw, keep, 'result'); } catch (e) {
            if (e instanceof OtherShape) throw new RecordingRefused(file, `a field of another shape than the part reads (${e.where})`);
            throw e;
          }
        }
      }
      return {c, file, body, isError};
    });
    // 2. the key values, before any rename can change one
    for (const k of kept) {
      const raw = JSON.stringify({args: k.c.args === undefined ? null : k.c.args, body: k.body === undefined ? null : k.body});
      for (const s of secrets) if (raw.includes(s)) throw new RecordingRefused(k.file, 'a value from the key files');
    }
    // 3. rename, and lay out the files
    learn(kept);
    for (const [from] of [...names, ...people]) if (from.length < MIN_NAME) throw new RecordingRefused('(all)', `a name to rename is under ${MIN_NAME} characters, too short to rename safely`);
    const files = kept.map(({c, file, body, isError}) => {
      let result = null;
      if (!c.transport) {
        if (isError) result = {isError: true, content: [{type: 'text', text: JSON.stringify(body)}]};
        else if (body === undefined) result = {content: []};
        else {
          const renamed = deep(body);
          result = c.remote === 'sentry' ? {content: [{type: 'text', text: JSON.stringify(renamed)}], structuredContent: renamed}
            : {content: [{type: 'text', text: JSON.stringify(renamed)}]};
        }
      }
      const doc = {_recorded: {by: 'testing/record.js', remote: c.remote, tool: c.tool}, request: {arguments: deep(c.args === undefined ? null : c.args)},
        ...(c.transport ? {transport: 'failed'} : {result})};
      return {file, doc, text: `${JSON.stringify(doc, null, 2)}\n`};
    });
    const runDoc = {at: run.at == null ? null : run.at, input: deep(run.input == null ? null : run.input), settings: deep(run.settings == null ? {} : run.settings)};
    files.push({file: 'run.json', doc: runDoc, text: `${JSON.stringify(runDoc, null, 2)}\n`});
    // 4. check every file as it would be written, then write them all
    for (const f of files) check(f);
    fs.mkdirSync(dir, {recursive: true});
    for (const f of files) fs.writeFileSync(path.join(dir, f.file), f.text);
    return files.map((f) => f.file);
  }

  function check({file, doc, text}) {
    for (const s of secrets) if (text.includes(s)) throw new RecordingRefused(file, 'a value from the key files');
    for (const re of SHAPES) if (re.test(text)) throw new RecordingRefused(file, 'a credential\'s shape');
    for (const k of DROPPED) if (text.includes(`"${k}"`) || text.includes(`\\"${k}\\"`)) throw new RecordingRefused(file, `a dropped field (${k})`);
    if (whole(org).test(text)) throw new RecordingRefused(file, 'the org\'s slug as it was');
    if (workspace != null && whole(workspace).test(text)) throw new RecordingRefused(file, 'the workspace as it was');
    for (const [from] of names.slice(workspace != null ? 2 : 1)) if (whole(from).test(text)) throw new RecordingRefused(file, 'another org\'s slug as it was');
    if (teamKey != null && new RegExp(`\\b${escape(teamKey)}(?=-\\d|\\b)`).test(text)) throw new RecordingRefused(file, 'the team\'s key as it was');
    for (const u of text.match(UUID) || []) if (!MADE_UUID.test(u)) throw new RecordingRefused(file, 'a uuid as it was');
    const walk = (v, key, where) => {
      if (FREE.has(key) && v !== null && typeof v !== 'string') throw new RecordingRefused(file, `free text that is not a string (${where})`);
      if (typeof v === 'string') {
        if (FREE.has(key)) {
          let ok = false;
          try { ok = freeText(v, where) === true; } catch { throw new RecordingRefused(file, `the free-text check failed (${where})`); }
          if (!ok) throw new RecordingRefused(file, `free text not on the list (${where})`);
        }
        if (key === 'url' && !URL_SHAPES.some((re) => re.test(v))) throw new RecordingRefused(file, `a url of another shape (${where})`);
        // a JSON text: check what it holds, as the part will read it
        if (v.startsWith('{') || v.startsWith('[')) {
          let inner;
          try { inner = JSON.parse(v); } catch { inner = undefined; }
          if (inner !== undefined) walk(inner, key, where);
        }
        return;
      }
      if (Array.isArray(v)) { v.forEach((x, i) => walk(x, key, `${where}[${i}]`)); return; }
      if (isObject(v)) for (const [k, x] of Object.entries(v)) walk(x, k, `${where}.${k}`);
    };
    walk(doc, null, file);
  }

  return {wrap, write, rewrite: (v) => deep(v)};
}

// The answer's body as the part reads it: Linear's from its first text, Sentry's from structuredContent (and an
// isError's status from its text, as both parts read it).
function bodyOf(remote, r) {
  if (!isObject(r)) return undefined;
  const first = Array.isArray(r.content) ? r.content.find((c) => isObject(c) && c.type === 'text' && typeof c.text === 'string') : null;
  const parsed = () => { try { return JSON.parse(first.text); } catch { return undefined; } };
  if (r.isError === true || remote === 'linear') return first == null ? undefined : parsed();
  return isObject(r.structuredContent) ? r.structuredContent : undefined;
}

// The key values in a folder of key files, read at run time on a recording run, to check that none is in the set.
// The folder is given (or CH_KEYS_DIR names it); there is no default. The values are never printed, logged or written;
// a file that can't be read is refused by name. Each line counts whole, its value after a NAME= too, and a url's key
// (the user part before '@') wherever it sits in the line.
function keysFromProbeFiles(dir = process.env.CH_KEYS_DIR) {
  if (typeof dir !== 'string' || dir === '') throw new TypeError('keysFromProbeFiles: give the key files\' folder, or set CH_KEYS_DIR');
  const out = new Set();
  for (const name of fs.readdirSync(dir)) {
    let v;
    try { v = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { throw new Error(`keysFromProbeFiles: ${name} could not be read`); }
    for (const line of v.split(/\r?\n/)) {
      const t = line.trim();
      if (t === '') continue;
      out.add(t);
      const eq = /^[A-Za-z_][A-Za-z0-9_]*=(.+)$/.exec(t);
      if (eq != null) out.add(eq[1].trim());
      for (const m of t.matchAll(/:\/\/([^@/:\s]+)(?::[^@/\s]*)?@/g)) out.add(m[1]);
    }
  }
  // each value at least 8 long, as makeRecorder takes them; a shorter one is no key to look for
  return [...out].filter((s) => s.length >= 8);
}

module.exports = {makeRecorder, keysFromProbeFiles, RecordingRefused, KEEP};
