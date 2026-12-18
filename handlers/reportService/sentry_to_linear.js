'use strict';
// ch-pack-sentry-to-linear/reportService.sentry_to_linear: {projects, window?} -> the report of the org's recent
// Sentry issues, every free-text field cleaned by the chain, with what was written to Linear, what failed, what may
// have been made, what was drafted, and earlier calls' writes in about the last day. The org is ch-access-sentry's: its
// sentryOrg setting, or the only organization its key sees; never input. The handler passes readPhase no chain, so
// the real one always runs.
const {readPhase} = require('../../lib/read');
const {repoAndFolder} = require('../../lib/repo-setting');
const {writePhase} = require('../../lib/write');
const clock = require('../../lib/clock');

const INPUT = ['projects', 'window', 'githubRepo', 'file'];
const {SHORT_ID} = require('../../lib/fallback');
const MAX_FILE = 10;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,49}$/;
const MAX_PROJECTS = 3;
const DAYS = [1, 7, 14, 30]; // the 4 of Sentry's count periods (24h, 7d, 14d, 30d; ch-access-sentry lib/remote.js) that are whole days up to 30: the window is then exactly the period counted
const DEFAULT_DAYS = 7;
const BUDGET_MS = 37000; // the run's cutoff, from its start

module.exports = async (input, ctx) => {
  const invalid = (message) => ctx.error('INPUT_REJECTED', message, null, {kind: 'caller'}); // the caller's input, the caller's error
  if (input == null || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).every((k) => INPUT.includes(k))) {
    throw invalid(`the only inputs are ${INPUT.slice(0, -1).join(', ')} and ${INPUT[INPUT.length - 1]}`);
  }
  const {projects} = input;
  if (!Array.isArray(projects) || projects.length < 1 || projects.length > MAX_PROJECTS || !projects.every((p) => typeof p === 'string' && SLUG.test(p))
    || new Set(projects).size !== projects.length) {
    throw invalid(`projects must be 1 to ${MAX_PROJECTS} different project slugs`);
  }
  const days = input.window === undefined ? DEFAULT_DAYS : input.window;
  if (!DAYS.includes(days)) throw invalid('window must be 1, 7, 14 or 30 days: for another number, Sentry\'s event counts would cover more days than the window');
  const given = input.githubRepo === undefined ? null : repoAndFolder(input.githubRepo);
  if (input.githubRepo !== undefined && given == null) throw invalid('githubRepo must be <owner>/<repository>, with :<folder> after it if needed');
  // file: the short ids the user named after seeing the look's answer or the drafts; only those may be created (Matt, 12-17)
  const {file} = input;
  if (file !== undefined && (!Array.isArray(file) || file.length < 1 || file.length > MAX_FILE || !file.every((s) => typeof s === 'string' && SHORT_ID.test(s))
    || new Set(file).size !== file.length)) {
    throw invalid(`file must be 1 to ${MAX_FILE} different Sentry short ids, as Sentry shows them (PROJECT-1A2)`);
  }
  const notAfter = clock.now() + BUDGET_MS;
  const read = await readPhase(ctx, {projects, days, notAfter, given}, {clock: () => clock.now(), timer: (t) => clock.until(t)});
  return {output: await writePhase(ctx, read, {notAfter, clock: () => clock.now(), file: file === undefined ? [] : file})};
};
