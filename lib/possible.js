'use strict';
// A possible match: an issue of the team, found by the fallback search, that a person may have written about the
// same error without the exact link. It is never written to; it turns the issue's create into a draft. Pure.
// Its rules read only the chained title and frame (the text the chain answered) and Linear's items.
const {holdsLink} = require('./match');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// a Linear id the answer can name: issue-report's own shape for one
const LINEAR_ID = /^[A-Z][A-Z0-9]{0,9}-[0-9]{1,9}$/;
// starting values, fixed when the labelled set is written, never tuned on its result
const OVERLAP = 0.6;
const MIN_WORD = 3;

const isObject = (o) => o != null && typeof o === 'object' && !Array.isArray(o);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const textOf = (item) => [item.title, item.description].filter((t) => typeof t === 'string').join('\n');
// words: lower-cased runs of letters or digits, of at least MIN_WORD characters, not a number, not a long hex run
const wordsOf = (t) => new Set((t.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
  .filter((w) => w.length >= MIN_WORD && !/^\p{N}+$/u.test(w) && !/^[0-9a-f]{8,}$/.test(w)));

// candidates: items of the team, not canceled, duplicate or archived (a person closed those as not this)
function candidate(item, team) {
  if (!isObject(item) || typeof item.uuid !== 'string' || !UUID.test(item.uuid)) return false;
  if (typeof item.teamId !== 'string' || item.teamId.toLowerCase() !== team.toLowerCase()) return false;
  return item.archivedAt == null && item.statusType !== 'canceled' && item.statusType !== 'duplicate';
}

// -> the rule that found it ('link', 'shortId' or 'words'), or null
function hit(item, {link, shortId, titleWords, frame}) {
  const text = textOf(item);
  if (holdsLink(item, link)) return 'link';
  // (a) the short id as a whole token, in any case (a link to the issue in any other form holds it too)
  if (new RegExp(`(?<![A-Za-z0-9-])${escape(shortId)}(?![A-Za-z0-9-])`, 'i').test(text)) return 'shortId';
  // (b) the same error in words: most of the title's words, and the frame's file name or function
  if (titleWords.size === 0) return null;
  const itemWords = wordsOf(text);
  let shared = 0;
  for (const w of titleWords) if (itemWords.has(w)) shared++;
  if (shared / titleWords.size < OVERLAP) return null;
  const lower = text.toLowerCase();
  const names = [frame && typeof frame.file === 'string' ? frame.file.split('/').pop() : null, frame ? frame.function : null];
  return names.some((n) => typeof n === 'string' && n.length >= MIN_WORD && lower.includes(n.toLowerCase())) ? 'words' : null;
}

// possibleOf(items, {team, link, shortId, title, frame}) -> {kind: 'possible', id, by} for the first item that may be the
// same issue (by: the rule that found it), {kind: 'none'}, or {kind: 'undecided'} when the first such item has no
// readable id to name
function possibleOf(items, {team, link, shortId, title, frame}) {
  const titleWords = wordsOf(typeof title === 'string' ? title : '');
  for (const item of items) {
    const by = candidate(item, team) ? hit(item, {link, shortId, titleWords, frame}) : null;
    if (by == null) continue;
    return typeof item.id === 'string' && LINEAR_ID.test(item.id) ? {kind: 'possible', id: item.id, by} : {kind: 'undecided'};
  }
  return {kind: 'none'};
}

module.exports = {possibleOf, LINEAR_ID, OVERLAP, MIN_WORD};
