'use strict';
// The look tool's words, as business cleared them (12-17). Every sentence of the answer comes from here; a change goes
// back to business. Pure.
// why the filing couldn't be told: the search by the issue's link (its list's own reasons, 'cut', 'link'), matchOf's
// unclear times and ties, a match with an id it can't name, and the second search's (by short id and a title word:
// its list's reasons said as the first's, 'noWord', 'possibleId')
const COULDNT_TELL = {
  bound: 'Linear\'s search found more than 1,000 issues and wasn\'t read to its end',
  noCursor: 'Linear\'s search couldn\'t be read past its first page',
  error: 'Linear answered the search with an error',
  answer: 'Linear\'s answer to the search couldn\'t be read',
  linear: 'Linear couldn\'t be reached for the search',
  input: 'the search was refused',
  cut: 'a Linear issue whose text Linear shortened may hold the link, and it couldn\'t be read whole',
  link: 'the issue\'s link couldn\'t be checked',
  createdAt: 'a Linear issue holding the link has no creation time to read',
  tie: 'two Linear issues holding the link were created, or closed, at the same moment',
  closedAt: 'a closed Linear issue holding the link has no closing time to read',
  lastSeen: 'Sentry\'s last-seen time for it couldn\'t be read',
  matchId: 'the Linear issue holding the link has an id that can\'t be named here',
  noWord: 'its title has no word to search Linear by',
  possibleId: 'a Linear issue that may match has an id that can\'t be named here'
};
const WHO_NOBODY = {
  off: 'looking up the files\' history is turned off',
  notAllowed: 'no GitHub key is allowed for these calls',
  unset: 'no GitHub repository is set for this project',
  unreadable: 'the githubRepos setting couldn\'t be read',
  noFiles: 'the error\'s stack names no file to look up',
  unread: 'GitHub\'s history couldn\'t be read this time',
  // (GitHub answers a path that isn't in the repository as one with no commit: this says only what it found)
  noHistory: 'GitHub found no commit on the default branch to the files checked from its stack (at most its first 3) in the year before the error was first seen'
};
const POSSIBLY = {
  link: (lin) => `${lin}'s description holds the link, but Linear's search by the link didn't find it`,
  shortId: (lin) => `${lin} names this short id but its description has no link to the issue`,
  words: (lin) => `${lin}'s title and the error's file or function match, but its description has no link to the issue`
};
const day = (iso) => (typeof iso === 'string' ? iso.slice(0, 10) : iso);

const filedText = (shortId, filed) => {
  if (filed.answer === 'yes' && filed.seenAgain === true) return `${shortId}: filed as ${filed.linear.id}, which is done; Sentry has seen the error since.`;
  if (filed.answer === 'yes' && filed.linear.open === false) return `${shortId}: filed as ${filed.linear.id}, which is closed.`;
  if (filed.answer === 'yes') return `${shortId}: filed as ${filed.linear.id}.`;
  if (filed.answer === 'possibly') {
    const why = POSSIBLY[filed.by];
    return why == null ? `${shortId}: possibly filed as ${filed.linear.id}.` : `${shortId}: possibly filed as ${filed.linear.id}: ${why(filed.linear.id)}.`;
  }
  return `${shortId}: not filed.`;
};
const couldntTellText = (shortId, why) => `${shortId}: couldn't tell whether it's filed: ${COULDNT_TELL[why] || why}.`;
const notCheckedText = (shortId, what) => `${shortId}: not checked: ${what}.`;
const TIME_RAN_OUT = 'the call\'s time ran out';

// who: Sentry's assignee, then each file's last commit; nobody, with why, when neither names anyone
function whoText(who) {
  const parts = [];
  if (typeof who.sentryAssignee === 'string') parts.push(`Assigned in Sentry to ${who.sentryAssignee}.`);
  else if (who.assigneeWithheld === true) parts.push('Sentry\'s assignee for it can\'t be shown here, or couldn\'t be read.');
  for (const f of who.commits) {
    if (f.named === false) parts.push(f.by == null ? `A file whose name can't be shown here last changed on ${day(f.date)}, by an author with no GitHub login.`
      : `A file whose name can't be shown here last changed by ${f.by} on ${day(f.date)}.`);
    else parts.push(f.by == null ? `${f.file} last changed on ${day(f.date)}, by an author with no GitHub login.` : `${f.file} last changed by ${f.by} on ${day(f.date)}.`);
  }
  if (parts.length === 0 && who.nobody != null) parts.push(`Nobody found: ${WHO_NOBODY[who.nobody] || who.nobody}.`);
  return parts;
}
// the issue's status, in Sentry's own word, for any but unresolved; one not of its shape gets no sentence, never a guess
const statusText = (s) => (typeof s === 'string' && /^[a-z][a-z_]{0,39}$/.test(s) && s !== 'unresolved' ? `Sentry marks it ${s}.` : null);
const PENDING = 'A write from this machine for it isn\'t known to have finished.';
// an issue Sentry listed that its part couldn't read at all, so with no short id (business: no period after the reason)
const unlistedText = (what) => `An issue Sentry listed couldn't be checked: ${what}`;
const noIssues = (projects, days) => `No unresolved issues in ${projects.join(', ')} in the last ${days === 1 ? 'day' : `${days} days`}.`;
// the call's time ran out before Sentry was searched (business, 12-17)
const NOT_SEARCHED = 'Sentry wasn\'t searched: the call reached its time limit first. Try again later.';

module.exports = {COULDNT_TELL, WHO_NOBODY, POSSIBLY, filedText, couldntTellText, notCheckedText, TIME_RAN_OUT, whoText, statusText, PENDING, noIssues, unlistedText, NOT_SEARCHED};
