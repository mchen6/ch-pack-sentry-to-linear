'use strict';
// ch-pack-sentry-to-linear/reportService.sentry_to_linear: {projects, window?} -> the report of the org's recent
// Sentry issues, every free-text field cleaned by the chain, with what was written to Linear, what failed, what may
// have been made, what was drafted, and earlier calls' writes in about the last day. The org is the sentryOrg setting of
// ch-access-sentry, never input. The handler passes readPhase no chain, so the real one always runs.
const {readPhase} = require('../../lib/read');
const {writePhase} = require('../../lib/write');
const clock = require('../../lib/clock');

const INPUT = ['projects', 'window'];
const SLUG = /^[a-z0-9][a-z0-9_-]{0,49}$/;
const MAX_PROJECTS = 3;
const MAX_DAYS = 30;
const DEFAULT_DAYS = 7;
const BUDGET_MS = 37000; // the run's cutoff, from its start

module.exports = async (input, ctx) => {
  const invalid = (message) => ctx.error('INPUT_REJECTED', message, null, {kind: 'caller'}); // the caller's input, the caller's error
  if (input == null || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).every((k) => INPUT.includes(k))) {
    throw invalid(`the only inputs are ${INPUT.join(' and ')}`);
  }
  const {projects} = input;
  if (!Array.isArray(projects) || projects.length < 1 || projects.length > MAX_PROJECTS || !projects.every((p) => typeof p === 'string' && SLUG.test(p))
    || new Set(projects).size !== projects.length) {
    throw invalid(`projects must be 1 to ${MAX_PROJECTS} different project slugs`);
  }
  const days = input.window === undefined ? DEFAULT_DAYS : input.window;
  if (!(Number.isSafeInteger(days) && days >= 1 && days <= MAX_DAYS)) throw invalid(`window must be a whole number of days from 1 to ${MAX_DAYS}`);
  const notAfter = clock.now() + BUDGET_MS;
  const read = await readPhase(ctx, {projects, days, notAfter}, {clock: () => clock.now()});
  return {output: await writePhase(ctx, read, {notAfter, clock: () => clock.now()})};
};
