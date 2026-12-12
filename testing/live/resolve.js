'use strict';
// The Sentry org and the fixture projects, found at run time and kept in memory only: never printed, logged, written
// or put in an error. The org is the one the read key sees (find_organizations; none or more than one is refused,
// never one picked); each fixture's project is the one its DSN's project id finds (find_projects with the id, which
// Sentry's MCP sends as id:<n>; none or more than one is refused), and its name ends in its role's word (api, web,
// worker), so a swapped DSN file is refused. A refusal names the fixture, never a slug.
//   await resolveSentry(call, {a: dsnFile, b: dsnFile, c: dsnFile}) -> {org, projects: {a, b, c}}
const fs = require('node:fs');

const FIXTURE = {a: 'api', b: 'web', c: 'worker'};

function projectIdOf(file, name) {
  let id = null;
  try {
    const u = new URL(fs.readFileSync(file, 'utf8').trim());
    const last = u.pathname.split('/').filter(Boolean).pop();
    if (/^[0-9]{1,20}$/.test(last || '')) id = last;
  } catch { /* not a URL */ }
  if (id == null) throw new Error(`the fixture project ${name}: its DSN file holds no project id`);
  return id;
}

async function resolveSentry(call, dsns) {
  const o = await call('find_organizations', {});
  const body = o.isError === false ? o.structured : null;
  if (body == null || !Array.isArray(body.organizations)) throw new Error('Sentry\'s org list was refused or not read');
  if (body.hasMore !== false) throw new Error('the Sentry key sees more than one page of orgs; the driver needs exactly one');
  if (body.organizations.length !== 1) throw new Error(`the Sentry key sees ${body.organizations.length} orgs; the driver needs exactly one`);
  const org = body.organizations[0].slug;
  const regionUrl = body.organizations[0].regionUrl != null ? body.organizations[0].regionUrl : null;
  if (typeof org !== 'string' || org === '') throw new Error('Sentry\'s org list holds no org name');
  const projects = {};
  for (const [k, file] of Object.entries(dsns)) {
    const name = FIXTURE[k] || k;
    const id = projectIdOf(file, name);
    const p = await call('find_projects', {organizationSlug: org, regionUrl, query: id});
    const list = p.isError === false && p.structured != null && Array.isArray(p.structured.projects) ? p.structured.projects : null;
    if (list == null) throw new Error(`the fixture project ${name}: Sentry's project list was refused or not read`);
    if (list.length !== 1 || typeof list[0].slug !== 'string') throw new Error(`the fixture project ${name}: its DSN's project id finds ${list.length} projects; the driver needs exactly one`);
    // (each slot's project carries its role's word, as the fixture's projects are named: a swapped DSN file is refused
    // here, before any raise; compared in memory, the name never shown)
    if (FIXTURE[k] != null && !new RegExp(`(^|[-_])${FIXTURE[k]}$`).test(list[0].slug)) throw new Error(`the fixture project ${name}: its DSN finds a project not named for ${name}`);
    projects[k] = list[0].slug;
  }
  return {org, projects};
}

module.exports = {resolveSentry, FIXTURE};
