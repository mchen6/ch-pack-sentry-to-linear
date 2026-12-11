'use strict';
// The githubRepos setting: `<sentry-project>=<owner>/<repo>[:<folder>]`, entries separated by ";". Each Sentry
// project's repository, and the folder in it its stack trace paths start from. Anything malformed makes the whole
// setting unreadable: no part of it is used. The repository and login grammars are ch-access-github's own (its
// lib/input.js parseRepo and authorLoginOf), so a repository read here is one fileCommits takes.

const MAX_LENGTH = 1024;
// the projects input's own pattern (api.json)
const PROJECT = /^[a-z0-9][a-z0-9_-]{0,49}$/;
const REPO = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]*(?:_[A-Za-z0-9]{3,8})?$/;
// fileCommits' path: relative, no "." or ".." or empty parts, no control character, line separator or backslash, at
// most 512 characters; a folder leaves room for a file under it
const MAX_FOLDER = 500;
const pathOk = (p, max) => typeof p === 'string' && p.length > 0 && p.length <= max && !p.startsWith('/')
  && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\\]/.test(p) && !p.split('/').some((part) => part === '..' || part === '.' || part === '');

// 'owner/name' -> {owner, name}, or null
function repoOf(value) {
  if (typeof value !== 'string') return null;
  const m = REPO.exec(value);
  if (m == null || m[2] === '.' || m[2] === '..') return null;
  return {owner: m[1], name: m[2]};
}

// a commit author's GitHub login: letters, digits and dashes, not starting with a dash; an enterprise's short code
// after an underscore; at most 39 characters, then "[bot]" for a bot
function loginOk(v) {
  if (typeof v !== 'string') return false;
  const name = v.endsWith('[bot]') ? v.slice(0, -'[bot]'.length) : v;
  return name.length <= 39 && LOGIN.test(name);
}

// the one place the setting is split into its entries: spaces and tabs around a ";" and at the ends are ignored;
// inside an entry nothing is
const entriesIn = (value) => value.split(';').map((e) => e.replace(/^[ \t]+|[ \t]+$/g, ''));

const UNREADABLE = Object.freeze({state: 'unreadable'});

// '<owner>/<repo>[:<folder>]' -> {repo, prefix} (prefix null with no folder), or null: one entry's repository and
// folder, as the setting reads them and as the githubRepo input is read
function repoAndFolder(text) {
  if (typeof text !== 'string') return null;
  const colon = text.indexOf(':');
  const repo = colon < 0 ? text : text.slice(0, colon);
  const prefix = colon < 0 ? null : text.slice(colon + 1);
  if (repoOf(repo) == null) return null;
  // a folder, and each of its parts, takes no space or tab at its start or end
  if (prefix !== null && (!pathOk(prefix, MAX_FOLDER) || prefix.split('/').some((part) => /^[ \t]|[ \t]$/.test(part)))) return null;
  return {repo, prefix};
}

// -> {state: 'unset'} | {state: 'unreadable'} | {state: 'ok', entries: Map(project -> {repo, prefix})}
function parseRepos(value) {
  if (value === undefined || value === null || value === '') return {state: 'unset'};
  // its length in code points, as the runtime counts a setting's maxLength
  if (typeof value !== 'string' || [...value].length > MAX_LENGTH) return UNREADABLE;
  const entries = new Map();
  for (const entry of entriesIn(value)) {
    const eq = entry.indexOf('=');
    if (eq < 0) return UNREADABLE;
    const project = entry.slice(0, eq);
    const where = repoAndFolder(entry.slice(eq + 1));
    if (!PROJECT.test(project) || entries.has(project) || where == null) return UNREADABLE;
    entries.set(project, where);
  }
  return {state: 'ok', entries};
}

module.exports = {parseRepos, repoAndFolder, repoOf, loginOk, pathOk, MAX_LENGTH};
