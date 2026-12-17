'use strict';
const test = require('node:test');
const assert = require('node:assert');
const texts = require('../lib/texts');

const URL = 'https://linear.app/acme-example/issue/ENG-90';
const AFTER = 'The run went on with the next one.';

test('a write that failed: each class in its own words, the stop lines on the entry that stopped the run', () => {
  const rows = [
    [{kind: 'create', why: 'scope'}, 'This Linear key can\'t create issues or comments, so this issue and the rest of the run are drafts.'],
    [{kind: 'comment', why: 'rate'}, 'Linear\'s rate limit was reached, so nothing more was written in this run; the rest are drafts.'],
    [{kind: 'create', why: 'teamUnread'}, 'The Linear team in your settings couldn\'t be read or checked, so nothing more was written in this run; the rest are drafts.'],
    [{kind: 'create', why: 'team', identifier: 'OPS-7', url: 'https://linear.app/acme-example/issue/OPS-7/x'},
      'Linear put the new issue OPS-7 in a team other than the one in your settings: https://linear.app/acme-example/issue/OPS-7/x. Nothing more was written in this run; the rest are drafts.'],
    [{kind: 'create', why: 'team', identifier: null, url: 'https://linear.app/acme-example/issue/OPS-7/x'},
      'Linear put the new issue in a team other than the one in your settings: https://linear.app/acme-example/issue/OPS-7/x. Nothing more was written in this run; the rest are drafts.'],
    [{kind: 'create', why: 'team', identifier: null, url: null},
      'Linear put the new issue in a team other than the one in your settings, without giving its id or link. Nothing more was written in this run; the rest are drafts.'],
    [{kind: 'create', why: 'team', identifier: 'OPS-7', url: null},
      'Linear put the new issue OPS-7 in a team other than the one in your settings. Nothing more was written in this run; the rest are drafts.'],
    [{kind: 'create', why: 'cap', cap: 'creates'}, 'This pack has reached its limit on new issues in this team (at most 20 for each Sentry organization in any 24 hours), so the rest of the new issues are drafts.'],
    [{kind: 'create', why: 'cap', cap: 'teamCreates'}, 'This pack has reached its limit on new issues in this team from this machine (at most 60 in any 24 hours, across all Sentry organizations), so the rest of the new issues are drafts.'],
    [{kind: 'create', why: 'cap', cap: 'readBack'}, 'This pack couldn\'t read this team\'s recent issues to check its limit, so the rest of the new issues are drafts.'],
    [{kind: 'create', why: 'cap', cap: 'tooMany'}, 'This team created more than 1,000 issues in about the last day, more than this pack can check against its limit, so it only drafts new issues while that lasts.'],
    [{kind: 'comment', why: 'cap', cap: 'comments'}, 'This pack has reached its limit on comments in this team from this machine (at most 50 in any 24 hours), so the rest of the comments are drafts.'],
    [{kind: 'comment', why: 'cap', cap: 'storeYoung'}, 'Comments are drafts: this pack started keeping its records on this machine less than 24 hours ago, so it can\'t yet count its comments in this team against its limit.'],
    [{kind: 'comment', why: 'cap', cap: 'oneADay'}, `Not written: this pack already commented on this Linear issue in the last day. ${AFTER}`],
    [{kind: 'comment', why: 'cap', cap: 'afterCreate'}, `Not written: this pack created this Linear issue in the last day, so it adds no comment to it yet. ${AFTER}`],
    [{kind: 'create', why: 'input'}, `Not written: it didn't pass the check made before every write. ${AFTER}`],
    [{kind: 'comment', why: 'late'}, `Not written: the run reached its time limit. ${AFTER}`],
    [{kind: 'create', why: 'dup'}, `Not written: it was already written, or another run has it under way. ${AFTER}`],
    [{kind: 'comment', why: 'notOpen'}, `Not written: its Linear issue is no longer open. ${AFTER}`],
    [{kind: 'create', why: 'store'}, `Not written: this pack couldn't record the write on this machine, so it didn't send it. ${AFTER}`],
    [{kind: 'create', why: 'busy'}, `Not written: another run of this pack on this machine was writing. ${AFTER}`],
    [{kind: 'comment', why: 'team'}, `Not written: its Linear issue is no longer in the team in your settings. ${AFTER}`],
    [{kind: 'create', why: 'unread'}, `Not written: Linear's issues couldn't be read to check it isn't already there. ${AFTER}`],
    [{kind: 'create', why: 'unclear'}, `Not written: more than one Linear issue links to this Sentry issue, or Linear's times for them couldn't be read. ${AFTER}`],
    [{kind: 'comment', why: 'unread'}, `Not written: Linear's comments on that issue couldn't be read to check this pack hasn't already commented in the last day. ${AFTER}`],
    [{kind: 'comment', why: 'unclear'}, `Not written: more than one Linear issue links to this Sentry issue, or Linear's times for them couldn't be read. ${AFTER}`]
  ];
  for (const [f, want] of rows) assert.strictEqual(texts.failedText(f), want, JSON.stringify(f));
});

test('a write drafted: each reason in its own words; a possible match named with its link, or alone without one', () => {
  const rows = [
    [{why: 'possibleMatch'}, {possibleMatch: 'ENG-77', url: 'https://linear.app/acme-example/issue/ENG-77'}, 'Drafted: this may already be in Linear as ENG-77 https://linear.app/acme-example/issue/ENG-77. If it isn\'t, name its short id in the file input to file it.'],
    [{why: 'possibleMatch'}, {possibleMatch: 'ENG-77', url: null}, 'Drafted: this may already be in Linear as ENG-77. If it isn\'t, name its short id in the file input to file it.'],
    // (business's words pending, 12-17: a new issue is filed only when named)
    [{why: 'notNamed'}, {}, 'Drafted: a new issue is filed only when you name it. To file this one, name its short id in the file input.'],
    [{why: 'closedMatch'}, {match: 'ENG-42', url: 'https://linear.app/acme-example/issue/ENG-42'},
      'Drafted: this matches the closed Linear issue ENG-42 https://linear.app/acme-example/issue/ENG-42, so this pack doesn\'t write to it. If the error is back, reopen that issue or add to it by hand.'],
    [{why: 'closedMatch'}, {match: 'ENG-42', url: null}, 'Drafted: this matches the closed Linear issue ENG-42, so this pack doesn\'t write to it. If the error is back, reopen that issue or add to it by hand.'],
    [{why: 'late'}, {}, 'Drafted: the run reached its time limit before this one.'],
    [{why: 'stopped'}, {}, 'Drafted: writing stopped earlier in this run (see above).'],
    [{why: 'storeUnread'}, {}, 'Nothing was written: this pack couldn\'t read its record of earlier writes on this machine, so every issue is a draft.'],
    [{why: 'capped'}, {kind: 'create'}, 'Drafted: new issues aren\'t being written in this run (see above).'],
    [{why: 'capped'}, {kind: 'comment'}, 'Drafted: comments aren\'t being written in this run (see above).'],
    [{why: 'cleaningUnreachable'}, {}, 'The cleaning steps couldn\'t be reached, so nothing was written, and the drafts leave out Sentry\'s text.']
  ];
  for (const [d, extra, want] of rows) assert.strictEqual(texts.draftedText(d, extra), want, `${d.why} ${JSON.stringify(extra)}`);
});

test('a named issue not filed: each reason in its own words', () => {
  const rows = [['notInRun', 'Not filed: this run didn\'t list it, for these projects and window.'], ['notChecked', 'Not filed: Sentry listed it, but it couldn\'t be read.'],
    ['undecided', 'Not filed: whether it\'s already in Linear couldn\'t be told.']];
  for (const [why, want] of rows) assert.strictEqual(texts.notFiledText({shortId: 'ACME-API-1', why}), want, why);
});

test('a write that may have been made, this run\'s or an earlier one\'s; an earlier run\'s write, with its link or its id alone', () => {
  assert.strictEqual(texts.mayText({shortId: 'ACME-API-1', kind: 'create', from: 'this'}),
    'Linear didn\'t confirm this issue, so it may have been made. Check the team before adding it by hand.');
  assert.strictEqual(texts.mayText({shortId: 'ACME-API-1', kind: 'comment', from: 'this'}),
    'Linear didn\'t confirm this comment, so it may have been made. Check the team before adding it by hand.');
  assert.strictEqual(texts.mayText({shortId: 'ACME-API-1', kind: 'create', from: 'earlier'}),
    'An earlier run\'s issue for ACME-API-1 may have been made: Linear didn\'t confirm it. Check the team before adding it by hand.');
  assert.strictEqual(texts.mayText({shortId: 'ACME-API-2', kind: 'comment', from: 'earlier'}),
    'An earlier run\'s comment for ACME-API-2 may have been made: Linear didn\'t confirm it. Check the team before adding it by hand.');
  assert.strictEqual(texts.earlierText({identifier: 'ENG-90', url: URL}), `Written by an earlier run in about the last day: ENG-90 ${URL}`);
  assert.strictEqual(texts.earlierText({identifier: 'ENG-90', url: null}), 'Written by an earlier run in about the last day: ENG-90');
  assert.strictEqual(texts.earlierText({identifier: null, url: null}), 'Written by an earlier run in about the last day (Linear\'s answer gave no id for it).');
});

test('an unknown class has no words: null, never another class\'s line', () => {
  assert.strictEqual(texts.failedText({kind: 'create', why: 'other'}), null);
  assert.strictEqual(texts.failedText({kind: 'create', why: 'cap', cap: 'other'}), null);
  assert.strictEqual(texts.draftedText({why: 'other'}, {}), null);
  assert.strictEqual(texts.mayText({shortId: 'ACME-API-1', kind: 'create', from: 'other'}), null);
});

test('the summary with writes: each clause by its outcomes in order, parts of 0 left out, one outcome as its single word', () => {
  // [category, outcome] per issue; categories: open (a Linear issue), none, closed, possible
  const S = (rows, notChecked = 0) => texts.summaryText(rows.map(([category, outcome]) => ({category, outcome})), notChecked);
  assert.strictEqual(S([]), 'Sentry returned no unresolved issue in the window for the projects asked. If you expected some, check the project names, and that your Sentry key\'s user is a member of those projects.');
  assert.strictEqual(S([['none', 'drafted']]), '1 Sentry issue in the window, most frequent first: 1 with none (an issue drafted).');
  assert.strictEqual(S([['open', 'drafted'], ['open', 'drafted']]), '2 Sentry issues in the window, most frequent first: 2 with a Linear issue (a comment drafted).');
  assert.strictEqual(S([['none', 'written'], ['none', 'written'], ['open', 'written'], ['closed', 'written']]),
    '4 Sentry issues in the window, most frequent first: 1 with a Linear issue (commented); 2 with none (created); 1 matched a closed Linear issue (created).');
  assert.strictEqual(S([['none', 'written'], ['none', 'written'], ['none', 'may'], ['none', 'failed'], ['none', 'drafted'], ['open', 'written'], ['open', 'drafted']]),
    '7 Sentry issues in the window, most frequent first: 2 with a Linear issue (1 commented, 1 drafted); 5 with none (2 created, 1 may have been made, 1 not written, 1 drafted).');
  assert.strictEqual(S([['none', 'may'], ['open', 'failed'], ['closed', 'drafted']]),
    '3 Sentry issues in the window, most frequent first: 1 with a Linear issue (not written); 1 with none (may have been made); 1 matched a closed Linear issue (an issue drafted).');
  assert.strictEqual(S([['possible', 'drafted'], ['none', 'written']], 2),
    '4 Sentry issues in the window, most frequent first: 1 with none (created); 1 with a possible match to check (an issue drafted); 2 not checked (each listed with its reason).');
  assert.strictEqual(S([], 1), '1 Sentry issue in the window, most frequent first: 1 not checked (each listed with its reason).');
});

// a run reads at most 10 issues, so with 10 there may be more in the window: the sentence says which 10 these are
test('the summary at the run\'s limit of 10, the issues not checked counted: the 10 most frequent, never a count of the window', () => {
  const S = (n, notChecked) => texts.summaryText(Array.from({length: n}, () => ({category: 'none', outcome: 'written'})), notChecked);
  assert.strictEqual(S(1, 0), '1 Sentry issue in the window, most frequent first: 1 with none (created).');
  assert.strictEqual(S(9, 0), '9 Sentry issues in the window, most frequent first: 9 with none (created).');
  assert.strictEqual(S(10, 0), 'The 10 most frequent Sentry issues in the window: 10 with none (created).');
  assert.strictEqual(S(9, 1), 'The 10 most frequent Sentry issues in the window: 9 with none (created); 1 not checked (each listed with its reason).');
  assert.strictEqual(S(7, 2), '9 Sentry issues in the window, most frequent first: 7 with none (created); 2 not checked (each listed with its reason).');
  assert.strictEqual(S(7, 3), 'The 10 most frequent Sentry issues in the window: 7 with none (created); 3 not checked (each listed with its reason).');
  assert.strictEqual(S(0, 10), 'The 10 most frequent Sentry issues in the window: 10 not checked (each listed with its reason).');
});

test('a run that reached its time limit before it searched Sentry says so, never that the window holds no issue', () => {
  assert.strictEqual(texts.summaryText([], 0, [], {deadlineHit: true}), 'Sentry wasn\'t searched: the run reached its time limit first. Try again later.');
  assert.strictEqual(texts.summaryText([], 0, [], {deadlineHit: false}), 'Sentry returned no unresolved issue in the window for the projects asked. If you expected some, check the project names, and that your Sentry key\'s user is a member of those projects.');
  // (the limit reached after the search: the issues not read are counted, as ever)
  assert.strictEqual(texts.summaryText([], 1, [], {deadlineHit: true}), '1 Sentry issue in the window, most frequent first: 1 not checked (each listed with its reason).');
});

// The run-wide GitHub lines are issue-report's own words: its summary of entries in each state ends with them.
test('the run-wide GitHub lines are issue-report\'s, said once after the counts, then the repository given and not used', () => {
  const {assemble} = require('@countinghouse/ch-step-issue-report/lib/issue-report');
  const summaryOf = (github) => assemble({org: 'acme-example', window: {from: '2026-11-24T12:00:00Z', to: '2026-12-01T12:00:00Z'},
    coverage: {deadlineHit: false}, issues: [1, 2].map((n) => ({shortId: `ACME-API-${n}`, level: 'error', count: 1, users: 1,
      firstSeen: '2026-11-30T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z', title: 't', culprit: null, linear: {match: null, possibleMatch: null},
      frames: [], github, ci: {state: github.state}}))}).output.summary;
  assert.ok(summaryOf({state: 'off'}).endsWith(` ${texts.NO_TOKEN}`));
  assert.ok(summaryOf({state: 'noRepo', why: 'unreadable'}).endsWith(` ${texts.UNREADABLE_SETTING}`));
  assert.ok(summaryOf({state: 'notAllowed'}).endsWith(` ${texts.NOT_ALLOWED}`));
  assert.deepStrictEqual(texts.githubRunLines([{github: {state: 'notAllowed'}}]), [texts.NOT_ALLOWED]);
  const off = [{github: {state: 'off'}}, {github: {state: 'off'}}];
  assert.deepStrictEqual(texts.githubRunLines(off, {givenUnused: true}), [texts.NO_TOKEN, texts.GIVEN_UNUSED]);
  assert.deepStrictEqual(texts.githubRunLines([{github: {state: 'noRepo', why: 'unset'}}], {}), []);
  // an unreadable setting is said from the GitHub step's answer, with no entry too
  assert.deepStrictEqual(texts.githubRunLines([], {unreadable: true}), [texts.UNREADABLE_SETTING]);
  const s = texts.summaryText([{category: 'none', outcome: 'written'}], 0, [texts.GIVEN_UNUSED]);
  assert.strictEqual(s, `1 Sentry issue in the window, most frequent first: 1 with none (created). ${texts.GIVEN_UNUSED}`);
});
