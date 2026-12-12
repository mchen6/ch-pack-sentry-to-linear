'use strict';
// The Sentry org and the fixture projects, found at run time and kept in memory: the one org the read key sees, and
// each project by the project id in its DSN. A refusal names the fixture (api, web or worker), never a slug.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {resolveSentry} = require('../resolve');
const tmpDir = require('./tmp-dirs').tmpDirs();

const SLUGS = {11: 'secret-slug-api', 12: 'secret-slug-web', 13: 'secret-slug-worker'};
function dsnFiles(ids = {a: 11, b: 12, c: 13}) {
  const dir = tmpDir('ch-p2-live-resolve-');
  return Object.fromEntries(Object.entries(ids).map(([k, id]) => {
    const f = path.join(dir, k);
    fs.writeFileSync(f, `https://fakepublic000${k}@o1.ingest.acme-example.invalid/${id}\n`);
    return [k, f];
  }));
}
const sentry = ({orgs = [{slug: 'org-slug-x', regionUrl: 'https://region.acme-example.invalid'}], hasMore = false, projects = (q) => (SLUGS[q] ? [{slug: SLUGS[q]}] : [])} = {}) => {
  const calls = [];
  return {calls, call: async (tool, args) => {
    calls.push({tool, args});
    if (tool === 'find_organizations') return {isError: false, json: [], structured: {organizations: orgs, hasMore, nextCursor: null}};
    return {isError: false, json: [], structured: {projects: projects(args.query)}};
  }};
};

test('the one org and each fixture\'s project by its DSN\'s project id', async () => {
  const s = sentry();
  assert.deepStrictEqual(await resolveSentry(s.call, dsnFiles()), {org: 'org-slug-x', projects: {a: 'secret-slug-api', b: 'secret-slug-web', c: 'secret-slug-worker'}});
  assert.deepStrictEqual(s.calls[1], {tool: 'find_projects', args: {organizationSlug: 'org-slug-x', regionUrl: 'https://region.acme-example.invalid', query: '11'}});
});

const noSlug = (re) => (e) => { assert.match(e.message, re); assert.doesNotMatch(e.message, /slug-/); return true; };

test('none, two or more than a page of orgs is refused, never one picked', async () => {
  await assert.rejects(resolveSentry(sentry({orgs: []}).call, dsnFiles()), noSlug(/the Sentry key sees 0 orgs; the driver needs exactly one/));
  await assert.rejects(resolveSentry(sentry({orgs: [{slug: 'org-slug-x'}, {slug: 'org-slug-y'}]}).call, dsnFiles()), noSlug(/sees 2 orgs/));
  await assert.rejects(resolveSentry(sentry({hasMore: true}).call, dsnFiles()), noSlug(/more than one page of orgs/));
});

test('a fixture whose project id finds no project, or two, is refused by its name', async () => {
  await assert.rejects(resolveSentry(sentry().call, dsnFiles({a: 11, b: 99, c: 13})), noSlug(/the fixture project web: its DSN's project id finds 0 projects/));
  await assert.rejects(resolveSentry(sentry({projects: () => [{slug: 'slug-1'}, {slug: 'slug-2'}]}).call, dsnFiles()), noSlug(/the fixture project api: its DSN's project id finds 2 projects/));
});

test('a DSN file that is not a DSN with a project id is refused by the fixture\'s name, its text not shown', async () => {
  const files = dsnFiles();
  fs.writeFileSync(files.c, 'not a dsn fakepublic000c');
  await assert.rejects(resolveSentry(sentry().call, files), (e) => { assert.match(e.message, /the fixture project worker: its DSN file holds no project id/); assert.doesNotMatch(e.message, /fakepublic/); return true; });
});

test('a fixture whose DSN finds a project not named for its role is refused by its name, before any raise', async () => {
  const swapped = {11: 'secret-slug-web', 12: 'secret-slug-api', 13: 'secret-slug-worker'};
  await assert.rejects(resolveSentry(sentry({projects: (q) => (swapped[q] ? [{slug: swapped[q]}] : [])}).call, dsnFiles()),
    noSlug(/the fixture project api: its DSN finds a project not named for api/));
  const near = {11: 'secret-slug-apis', 12: 'secret-slug-web', 13: 'secret-slug-worker'};
  await assert.rejects(resolveSentry(sentry({projects: (q) => (near[q] ? [{slug: near[q]}] : [])}).call, dsnFiles()),
    noSlug(/the fixture project api: its DSN finds a project not named for api/));
});
