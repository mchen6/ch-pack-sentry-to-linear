'use strict';
// ch-pack-sentry-to-linear/reportService.sentry_to_linear_lookup: reads only. {shortIds} or {projects, window?} -> for
// Sentry's issues of those short ids (in any project and status), or the projects' most frequent unresolved ones in the
// window, whether each is filed in Linear, who could look at it, and whether a write from this machine
// for it isn't known to have finished. It runs sentry_to_linear's read phase (lib/read.js) and builds its answer from
// that alone (lib/lookup.js): it never requires lib/write.js, so no path of it can reach a write action
// (test/look.test.js pins that, and that no file it loads names one).
const {readPhase} = require('../../lib/read');
const {answerOf} = require('../../lib/lookup');
const {SHORT_ID} = require('../../lib/fallback');
const clock = require('../../lib/clock');

const INPUT = ['shortIds', 'projects', 'window'];
const MAX_IDS = 10;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,49}$/;
const MAX_PROJECTS = 3;
const DAYS = [1, 7, 14, 30];
const DEFAULT_DAYS = 7;
const BUDGET_MS = 37000;
// Sentry's assignee by its full name, made plain and cut to 80 characters (Matt, 12-17); never anything with an @ (lib/lookup.js).
// The filing tool keeps issue-report's one-word rule: what it writes, people without Sentry access read.
const SHOW_NAMES = true;

const look = async (input, ctx) => {
  const invalid = (message) => ctx.error('INPUT_REJECTED', message, null, {kind: 'caller'});
  if (input == null || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).every((k) => INPUT.includes(k))) {
    throw invalid('the only inputs are shortIds, or projects and window');
  }
  const notAfter = () => clock.now() + BUDGET_MS;
  const options = {clock: () => clock.now(), timer: (t) => clock.until(t)};
  if ((input.shortIds === undefined) === (input.projects === undefined)) throw invalid('give either shortIds or projects, not both');
  if (input.shortIds !== undefined) {
    const {shortIds} = input;
    if (input.window !== undefined) throw invalid('window goes with projects only: issues asked by short id are read whatever their time');
    if (!Array.isArray(shortIds) || shortIds.length < 1 || shortIds.length > MAX_IDS || !shortIds.every((s) => typeof s === 'string' && SHORT_ID.test(s))
      || new Set(shortIds).size !== shortIds.length) {
      throw invalid(`shortIds must be 1 to ${MAX_IDS} different Sentry short ids, as Sentry shows them (PROJECT-1A2)`);
    }
    const read = await readPhase(ctx, {projects: [], days: null, notAfter: notAfter(), given: null, showNames: SHOW_NAMES, shortIds}, options);
    return {output: answerOf(read, {byId: true})};
  }
  const {projects} = input;
  if (!Array.isArray(projects) || projects.length < 1 || projects.length > MAX_PROJECTS || !projects.every((p) => typeof p === 'string' && SLUG.test(p))
    || new Set(projects).size !== projects.length) {
    throw invalid(`projects must be 1 to ${MAX_PROJECTS} different project slugs`);
  }
  const days = input.window === undefined ? DEFAULT_DAYS : input.window;
  if (!DAYS.includes(days)) throw invalid('window must be 1, 7, 14 or 30 days');
  const read = await readPhase(ctx, {projects, days, notAfter: notAfter(), given: null, showNames: SHOW_NAMES}, options);
  return {output: answerOf(read, {projects, days})};
};

module.exports = look;
module.exports.SHOW_NAMES = SHOW_NAMES;
