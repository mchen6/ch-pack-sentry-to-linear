'use strict';
// The fallback search's query: Sentry's short id and one word of the CHAINED title, so no text the chain didn't
// answer reaches Linear. Pure.
const {OWN} = require('./batch');

// the one short id shape
const SHORT_ID = /^[A-Z0-9][A-Z0-9_-]{0,49}-[0-9A-Z]{1,12}$/;
// redact's 12 tag names and the placeholder's words of 4 or more letters are never the word
const NOT_A_WORD = new Set([...OWN.split('|'), 'text', 'withheld', 'could', 'cleaned', 'safely', 'original', 'sentry'].map((w) => w.toLowerCase()));
const MARKER_LINE = /^F\d+\|/;

// the longest run of 4 to 32 ASCII letters in the chained title (the first of equal length), or null
function wordOf(title) {
  if (typeof title !== 'string') return null;
  let best = null;
  for (const line of title.split(/\r\n|[\n\r\u2028\u2029\u0085]/)) {
    if (MARKER_LINE.test(line)) continue;
    for (const m of line.matchAll(/[A-Za-z]+/g)) {
      const w = m[0];
      if (w.length < 4 || w.length > 32 || NOT_A_WORD.has(w.toLowerCase())) continue;
      if (best == null || w.length > best.length) best = w;
    }
  }
  return best;
}

// the query, or null when there's no word: the short id is left out when it fails its shape
function queryOf(shortId, chainedTitle) {
  const word = wordOf(chainedTitle);
  if (word == null) return null;
  return typeof shortId === 'string' && SHORT_ID.test(shortId) ? `${shortId} ${word}` : word;
}

module.exports = {SHORT_ID, wordOf, queryOf};
