'use strict';
// The words a person reads in the answer: one line for each entry of failed, drafted, mayHaveBeenMade and
// writtenEarlier, and the summary with writes. Each line is fixed text with the entry's own ids and links filled in;
// a class with no words here gets null, never another class's line.

const {MAX_ISSUES} = require('./issue-report');

const AFTER = 'The run went on with the next one.';
const notWritten = (reason) => `Not written: ${reason}. ${AFTER}`;
const STOP = 'Nothing more was written in this run; the rest are drafts.';
// an id and its link, or the id alone when there is no link
const named = (id, url) => (url != null ? `${id} ${url}` : id);

const REASON = {
  input: 'it didn\'t pass the check made before every write',
  late: 'the run reached its time limit',
  dup: 'it was already written, or another run has it under way',
  notOpen: 'its Linear issue is no longer open',
  store: 'this pack couldn\'t record the write on this machine, so it didn\'t send it',
  busy: 'another run of this pack on this machine was writing'
};
const UNCLEAR = 'more than one Linear issue links to this Sentry issue, or Linear\'s times for them couldn\'t be read';
const REASON_OF = {
  create: {unread: 'Linear\'s issues couldn\'t be read to check it isn\'t already there', unclear: UNCLEAR},
  comment: {
    team: 'its Linear issue is no longer in the team in your settings',
    unread: 'Linear\'s comments on that issue couldn\'t be read to check this pack hasn\'t already commented in the last day',
    unclear: UNCLEAR
  }
};
const CAP = {
  creates: 'This pack has reached its limit on new issues in this team (at most 20 for each Sentry organization in any 24 hours), so the rest of the new issues are drafts.',
  teamCreates: 'This pack has reached its limit on new issues in this team from this machine (at most 60 in any 24 hours, across all Sentry organizations), so the rest of the new issues are drafts.',
  readBack: 'This pack couldn\'t read this team\'s recent issues to check its limit, so the rest of the new issues are drafts.',
  tooMany: 'This team created more than 1,000 issues in about the last day, more than this pack can check against its limit, so it only drafts new issues while that lasts.',
  comments: 'This pack has reached its limit on comments in this team from this machine (at most 50 in any 24 hours), so the rest of the comments are drafts.',
  storeYoung: 'Comments are drafts: this pack started keeping its records on this machine less than 24 hours ago, so it can\'t yet count its comments in this team against its limit.',
  oneADay: notWritten('this pack already commented on this Linear issue in the last day'),
  afterCreate: notWritten('this pack created this Linear issue in the last day, so it adds no comment to it yet')
};

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// failed: {kind, why, cap?, identifier?, url?}
function failedText(f) {
  if (f.why === 'scope') return 'This Linear key can\'t create issues or comments, so this issue and the rest of the run are drafts.';
  if (f.why === 'rate') return `Linear's rate limit was reached, so nothing more was written in this run; the rest are drafts.`;
  if (f.why === 'teamUnread') return `The Linear team in your settings couldn't be read or checked, so nothing more was written in this run; the rest are drafts.`;
  if (f.why === 'team' && f.kind === 'create') {
    if (f.identifier == null && f.url == null) return `Linear put the new issue in a team other than the one in your settings, without giving its id or link. ${STOP}`;
    if (f.url == null) return `Linear put the new issue ${f.identifier} in a team other than the one in your settings. ${STOP}`;
    const id = f.identifier != null ? ` ${f.identifier}` : '';
    return `Linear put the new issue${id} in a team other than the one in your settings: ${f.url}. ${STOP}`;
  }
  if (f.why === 'cap') return own(CAP, f.cap) ? CAP[f.cap] : null;
  if (own(REASON, f.why)) return notWritten(REASON[f.why]);
  const of = REASON_OF[f.kind];
  return of != null && own(of, f.why) ? notWritten(of[f.why]) : null;
}

// drafted: {why}, with what its line names: possibleMatch {possibleMatch, url}, closedMatch and commentNotNamed {match, url},
// capped {kind}
function draftedText(d, x = {}) {
  switch (d.why) {
    case 'possibleMatch': return `Drafted: this may already be in Linear as ${named(x.possibleMatch, x.url)}. If it isn't, name its short id in the file input to file it.`;
    case 'notNamed': return 'Drafted: a new issue is filed only when you name it. To file this one, name its short id in the file input.';
    case 'commentNotNamed': return `Drafted: this run was given other issues to file, so it didn't add this comment to ${named(x.match, x.url)}. To add it, name its short id in the file input, or run again without it.`;
    case 'closedMatch': return `Drafted: this matches the closed Linear issue ${named(x.match, x.url)}, so this pack doesn't write to it. If the error is back, reopen that issue or add to it by hand.`;
    case 'late': return 'Drafted: the run reached its time limit before this one.';
    case 'stopped': return 'Drafted: writing stopped earlier in this run (see above).';
    case 'storeUnread': return 'Nothing was written: this pack couldn\'t read its record of earlier writes on this machine, so every issue is a draft.';
    case 'capped': return x.kind === 'create' ? 'Drafted: new issues aren\'t being written in this run (see above).'
      : x.kind === 'comment' ? 'Drafted: comments aren\'t being written in this run (see above).' : null;
    case 'cleaningUnreachable': return 'The cleaning steps couldn\'t be reached, so nothing was written, and the drafts leave out Sentry\'s text.';
    default: return null;
  }
}

const NOUN = {create: 'issue', comment: 'comment'};
// mayHaveBeenMade: {shortId, kind, from}
function mayText(m) {
  const noun = own(NOUN, m.kind) ? NOUN[m.kind] : null;
  if (noun == null) return null;
  if (m.from === 'this') return `Linear didn't confirm this ${noun}, so it may have been made. Check the team before adding it by hand.`;
  if (m.from === 'earlier') return `An earlier run's ${noun} for ${m.shortId} may have been made: Linear didn't confirm it. Check the team before adding it by hand.`;
  return null;
}

// writtenEarlier: {identifier, url}
const earlierText = (w) => (w.identifier == null ? 'Written by an earlier run in about the last day (Linear\'s answer gave no id for it).'
  : `Written by an earlier run in about the last day: ${named(w.identifier, w.url)}`);

// The summary with writes: rows [{category, outcome}] in report order, category open|none|closed|possible, outcome
// written|may|failed|drafted; and the count not checked. A clause's parts in this order, parts of 0 left out; one
// outcome alone is its single word; a possible match is always drafted.
const CLAUSES = [['open', 'with a Linear issue', 'commented', 'a comment drafted'], ['none', 'with none', 'created', 'an issue drafted'],
  ['closed', 'matched a closed Linear issue', 'created', 'an issue drafted']];
const NOT_SEARCHED = 'Sentry wasn\'t searched: the run reached its time limit first. Try again later.';
// Sentry's search gave an 11th issue (ch-access-sentry's more; business's words pending, 12-17)
const MORE = 'Sentry\'s search gave more than 10 issues: only its 10 most frequent were taken, and the rest weren\'t read.';
// (what Sentry returned, never that there is none: its search may answer an empty list for a project that doesn't exist,
// or that the key's user is not a member of)
const NONE_RETURNED = 'Sentry returned no unresolved issue in the window for the projects asked. If you expected some, check the project names, '
  + 'and that your Sentry key\'s user is a member of those projects.';
// a named issue the run couldn't create, by why (business's words pending)
const NOT_FILED = {
  notInRun: 'Not filed: this run didn\'t list it, for these projects and window.',
  notChecked: 'Not filed: Sentry listed it, but it couldn\'t be read.',
  undecided: 'Not filed: whether it\'s already in Linear couldn\'t be told.'
};
const notFiledText = (n) => NOT_FILED[n.why] || null;
function summaryText(rows, notChecked, runLines = [], {deadlineHit = false, notNamed = 0, notFiled = 0, more = false, commentsNotNamed = 0} = {}) {
  const seen = rows.length + notChecked;
  // (nothing seen past the run's time limit: ch-access-sentry stops there before its search, never after one)
  if (seen === 0) return deadlineHit === true ? NOT_SEARCHED : NONE_RETURNED;
  const clauses = [];
  for (const [category, what, done, drafted] of CLAUSES) {
    const of = rows.filter((r) => r.category === category);
    if (of.length === 0) continue;
    const parts = [['written', done], ['may', 'may have been made'], ['failed', 'not written'], ['drafted', 'drafted']]
      .map(([outcome, word]) => [of.filter((r) => r.outcome === outcome).length, outcome, word]).filter(([k]) => k > 0);
    const single = parts.length === 1 ? (parts[0][1] === 'drafted' ? drafted : parts[0][2]) : null;
    clauses.push(`${of.length} ${what} (${single != null ? single : parts.map(([k, , word]) => `${k} ${word}`).join(', ')})`);
  }
  const possible = rows.filter((r) => r.category === 'possible').length;
  if (possible > 0) clauses.push(`${possible} with a possible match to check (an issue drafted)`);
  if (notChecked > 0) clauses.push(`${notChecked} not checked (each listed with its reason)`);
  // (a run reads at most MAX_ISSUES, the not checked included: whether Sentry had more is said only from its own more)
  const which = seen >= MAX_ISSUES ? `The ${seen} most frequent Sentry issues in the window`
    : `${seen} Sentry issue${seen === 1 ? '' : 's'} in the window, most frequent first`;
  if (notFiled > 0) clauses.push(`${notFiled} named but not filed (each listed with its reason)`);
  const toName = notNamed > 0 ? ['New issues are filed only when you name them: give the short ids of the drafts to file in the file input.'] : [];
  // (a run given ids writes for them alone, comments included: said when a comment was left out for it -- business, 12-17)
  if (commentsNotNamed > 0) toName.push('Comments are added only to the named issues when the file input is given.');
  return [`${which}: ${clauses.join('; ')}.`, ...(more === true ? [MORE] : []), ...toName, ...runLines].join(' ');
}

// The run-wide GitHub lines, each said once after the summary: no token, no key allowed and an unreadable githubRepos setting, as
// ch-step-issue-report says them in its own summary (test/texts.test.js holds them to its words), then a githubRepo
// given and not used because more than one project has no entry in the setting.
const NO_TOKEN = 'No commit was checked in this run (no GitHub token).';
const NOT_ALLOWED = 'No commit was checked in this run: no GitHub key is allowed for these calls (none is set up for them, or the one set up is '
  + 'for something else); countinghouse\'s log, from when the module loaded, says which.';
const UNREADABLE_SETTING = 'No commit was checked in this run: the githubRepos setting couldn\'t be read. Each entry is <Sentry project>=<owner>/<repository>, '
  + 'with :<folder> after it if needed, and entries are separated by ";".';
const GIVEN_UNUSED = 'The GitHub repository given for this run wasn\'t used: more than one Sentry project in this run has no entry in the githubRepos setting.';
// (an unreadable setting is said from the GitHub step's own answer, so a run with no entry says it too)
const githubRunLines = (entries, {unreadable = false, givenUnused = false} = {}) => [...(entries.some((e) => e.github.state === 'off') ? [NO_TOKEN] : []),
  ...(entries.some((e) => e.github.state === 'notAllowed') ? [NOT_ALLOWED] : []),
  ...(unreadable === true ? [UNREADABLE_SETTING] : []), ...(givenUnused === true ? [GIVEN_UNUSED] : [])];

module.exports = {failedText, draftedText, notFiledText, mayText, earlierText, summaryText, githubRunLines, NO_TOKEN, NOT_ALLOWED, UNREADABLE_SETTING, GIVEN_UNUSED, NOT_SEARCHED, MORE};
