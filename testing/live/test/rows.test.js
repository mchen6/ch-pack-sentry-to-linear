'use strict';
// Each E row's pass rule, over a run's answer and what the driver read back: a list of failures, empty
// when the row passes.
const test = require('node:test');
const assert = require('node:assert');
const {ROWS} = require('../rows');
const {failedText} = require('../../../lib/texts');

const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
const OTHER = 'f1b2c3d4-0000-4000-8000-0123456789ab';
const LINK = 'https://acme-example.sentry.io/issues/API-7';
const MARK = 'Added by countinghouse from Sentry';
const answer = (over = {}) => ({issues: [], written: [], writtenEarlier: [], failed: [], mayHaveBeenMade: [], drafted: [], summary: '', ...over});
const created = (over = {}) => ({kind: 'create', shortId: 'API-7', identifier: 'ENG-9', linearId: 'u9', teamId: TEAM, url: 'https://linear.example.invalid/ENG-9', ...over});
const issue = (over = {}) => ({id: 'ENG-9', title: 'TypeError: boom mk-r1', teamId: TEAM, statusType: 'backlog', description: `x ${LINK} y`, ...over});

test('E1 passes on one new issue, as built, in backlog, in the resolved team', () => {
  const ctx = {team: TEAM, answer: answer({issues: [{shortId: 'API-7', link: LINK}], written: [created()]}), after: {marked: [issue()]}};
  assert.deepStrictEqual(ROWS.E1.check(ctx), []);
});

test('E1 fails on a second issue, another team, another state or a missing link', () => {
  const base = {team: TEAM, answer: answer({issues: [{shortId: 'API-7', link: LINK}], written: [created()]})};
  assert.match(ROWS.E1.check({...base, after: {marked: [issue(), issue({id: 'ENG-10'})]}}).join('\n'), /2 issues/);
  assert.match(ROWS.E1.check({...base, after: {marked: [issue({teamId: OTHER})]}}).join('\n'), /team/);
  assert.match(ROWS.E1.check({...base, after: {marked: [issue({statusType: 'triage'})]}}).join('\n'), /backlog/);
  assert.match(ROWS.E1.check({...base, after: {marked: [issue({description: 'no link'})]}}).join('\n'), /link/);
  assert.match(ROWS.E1.check({team: TEAM, answer: answer(), after: {marked: [issue()]}}).join('\n'), /written/);
});

const seed = (comments, over = {}) => ({title: 'seed', description: `d ${LINK}`, statusType: 'started', comments, ...over});

test('E2 passes on one marked comment on the matched issue and nothing else changed', () => {
  const ctx = {seedId: 'ENG-3', answer: answer({written: [{kind: 'comment', identifier: 'ENG-3', shortId: 'API-7'}]}),
    before: {seed: seed([{body: 'a person'}])}, after: {seed: seed([{body: 'a person'}, {body: `${MARK} (mk-r1)\nmore`}]), marked: []}};
  assert.deepStrictEqual(ROWS.E2.check(ctx), []);
});

test('E2 fails on no comment, two comments, an unmarked one, a changed field or a create', () => {
  const w = answer({written: [{kind: 'comment', identifier: 'ENG-3', shortId: 'API-7'}]});
  const before = {seed: seed([])};
  assert.match(ROWS.E2.check({seedId: 'ENG-3', answer: w, before, after: {seed: seed([]), marked: []}}).join('\n'), /1 new comment/);
  assert.match(ROWS.E2.check({seedId: 'ENG-3', answer: w, before, after: {seed: seed([{body: MARK}, {body: MARK}]), marked: []}}).join('\n'), /1 new comment/);
  assert.match(ROWS.E2.check({seedId: 'ENG-3', answer: w, before, after: {seed: seed([{body: 'plain'}]), marked: []}}).join('\n'), /marker/);
  assert.match(ROWS.E2.check({seedId: 'ENG-3', answer: w, before, after: {seed: seed([{body: MARK}], {statusType: 'completed'}), marked: []}}).join('\n'), /statusType/);
  assert.match(ROWS.E2.check({seedId: 'ENG-3', answer: answer({written: [created()]}), before, after: {seed: seed([{body: MARK}]), marked: [issue()]}}).join('\n'), /written/);
});

test('E5 passes on a draft for the possible match and nothing written to it', () => {
  const ctx = {seedId: 'ENG-4', answer: answer({issues: [{shortId: 'API-7', linear: {match: null, possibleMatch: 'ENG-4'}}], drafted: [{shortId: 'API-7', why: 'possibleMatch', text: 't'}]}),
    before: {seed: seed([])}, after: {seed: seed([]), marked: []}};
  assert.deepStrictEqual(ROWS.E5.check(ctx), []);
  assert.match(ROWS.E5.check({...ctx, after: {seed: seed([{body: MARK}]), marked: []}}).join('\n'), /comment/);
  assert.match(ROWS.E5.check({...ctx, answer: answer({issues: ctx.answer.issues})}).join('\n'), /draft/);
});

test('E6 passes when the same run again writes nothing new and lists the first run\'s writes as earlier', () => {
  const first = answer({written: [created(), {kind: 'comment', identifier: 'ENG-3', shortId: 'API-8'}]});
  const again = answer({writtenEarlier: [{kind: 'create', shortId: 'API-7'}, {kind: 'comment', shortId: 'API-8'}]});
  const ctx = {first, answer: again, before: {marked: [issue()], seed: seed([{body: MARK}])}, after: {marked: [issue()], seed: seed([{body: MARK}])}};
  assert.deepStrictEqual(ROWS.E6.check(ctx), []);
  assert.match(ROWS.E6.check({...ctx, answer: answer({written: [created()]})}).join('\n'), /written/);
  assert.match(ROWS.E6.check({...ctx, after: {marked: [issue(), issue({id: 'ENG-10'})], seed: seed([{body: MARK}])}}).join('\n'), /new issue/);
  assert.match(ROWS.E6.check({...ctx, after: {marked: [issue()], seed: seed([{body: MARK}, {body: MARK}])}}).join('\n'), /comment/);
});

test('E8 passes on drafts only, with the scope line said once', () => {
  const line = failedText({why: 'scope'});
  const ctx = {answer: answer({failed: [{kind: 'create', why: 'scope', shortId: 'API-7', text: line}], drafted: [{shortId: 'API-7', why: 'stopped', text: 'd'}, {shortId: 'API-8', why: 'stopped', text: 'd'}]}), after: {marked: []}};
  assert.deepStrictEqual(ROWS.E8.check(ctx), []);
  assert.match(ROWS.E8.check({...ctx, answer: {...ctx.answer, failed: [ctx.answer.failed[0], ctx.answer.failed[0]]}}).join('\n'), /once/);
  assert.match(ROWS.E8.check({...ctx, after: {marked: [issue()]}}).join('\n'), /issue/);
});

test('W0 (the warm-up) passes when the comment on the open seed comes back as storeYoung and Linear shows none', () => {
  const ctx = {seedId: 'ENG-3', answer: answer({issues: [{shortId: 'API-7', linear: {match: {id: 'ENG-3', open: true}, possibleMatch: null}}],
    failed: [{kind: 'comment', why: 'cap', cap: 'storeYoung', shortId: 'API-7', text: 't'}]}), before: {seed: seed([])}, after: {seed: seed([]), marked: []}};
  assert.deepStrictEqual(ROWS.W0.check(ctx), []);
  assert.match(ROWS.W0.check({...ctx, answer: answer({issues: ctx.answer.issues, written: [{kind: 'comment', identifier: 'ENG-3', shortId: 'API-7'}]})}).join('\n'), /storeYoung/);
  assert.match(ROWS.W0.check({...ctx, after: {seed: seed([{body: MARK}]), marked: []}}).join('\n'), /comment/);
  assert.match(ROWS.W0.check({...ctx, answer: {...ctx.answer, issues: [...ctx.answer.issues, {shortId: 'API-8', linear: {match: null, possibleMatch: null}}]}}).join('\n'), /only the seed's/);
});

test('E3 passes on one new issue naming the completed one Sentry saw again', () => {
  const ctx = {team: TEAM, seedId: 'ENG-5', answer: answer({issues: [{shortId: 'API-7', link: LINK, linear: {match: {id: 'ENG-5', open: false}, possibleMatch: null}}], written: [created()]}),
    before: {seed: seed([], {statusType: 'completed'})}, after: {marked: [issue({description: `x ${LINK} ENG-5 y`})], seed: seed([], {statusType: 'completed'})}};
  assert.deepStrictEqual(ROWS.E3.check(ctx), []);
  assert.match(ROWS.E3.check({...ctx, after: {...ctx.after, marked: [issue()]}}).join('\n'), /name/);
  assert.match(ROWS.E3.check({...ctx, after: {...ctx.after, seed: seed([{body: MARK}], {statusType: 'completed'})}}).join('\n'), /seed/);
});

test('E4 passes when the cancelled and the archived match are each listed with their match and nothing is written', () => {
  const two = {seeds: {cancelled: 'ENG-6', archived: 'ENG-7'}};
  const ctx = {...two, answer: answer({issues: [{shortId: 'API-7', linear: {match: {id: 'ENG-6', open: false}, possibleMatch: null}}, {shortId: 'API-8', linear: {match: {id: 'ENG-7', open: false}, possibleMatch: null}}],
    drafted: [{shortId: 'API-7', why: 'closedMatch', text: 't'}, {shortId: 'API-8', why: 'closedMatch', text: 't'}]}),
  before: {seeds: {cancelled: seed([]), archived: seed([])}}, after: {seeds: {cancelled: seed([]), archived: seed([])}, marked: []}};
  assert.deepStrictEqual(ROWS.E4.check(ctx), []);
  assert.match(ROWS.E4.check({...ctx, answer: {...ctx.answer, drafted: ctx.answer.drafted.slice(0, 1)}}).join('\n'), /archived/);
  assert.match(ROWS.E4.check({...ctx, after: {...ctx.after, marked: [issue()]}}).join('\n'), /issue/);
  assert.match(ROWS.E4.check({...ctx, after: {...ctx.after, seeds: {cancelled: seed([{body: MARK}]), archived: seed([])}}}).join('\n'), /cancelled/);
});

test('E7 passes when the team reaches 20 in the window and the next new issue is drafted with the cap\'s words', () => {
  const capLine = failedText({why: 'cap', cap: 'creates'});
  const ctx = {k: 17, answer: answer({written: [created(), created({shortId: 'API-8'}), created({shortId: 'API-9'})],
    failed: [{kind: 'create', why: 'cap', cap: 'creates', shortId: 'API-10', text: capLine}]}), after: {windowCreates: 20, marked: []}};
  assert.deepStrictEqual(ROWS.E7.check(ctx), []);
  assert.match(ROWS.E7.check({...ctx, after: {windowCreates: 21, marked: []}}).join('\n'), /21/);
  assert.match(ROWS.E7.check({...ctx, answer: {...ctx.answer, failed: []}}).join('\n'), /cap/);
  assert.match(ROWS.E7.check({...ctx, answer: {...ctx.answer, written: ctx.answer.written.slice(1)}}).join('\n'), /3 creates/);
});

// a new issue's title as the draft shows it, and as Linear gives it back: with an empty line before the block
const titled = (title) => ['Sentry\'s title:', '', '```', title, '```'].join('\n');

// E9's values are built here from parts, plainly fake
const SECRETS = [['fake', 'secret', 'value', '1'].join('-'), ['4111', '1111', '1111', '1111'].join(' ')];

test('E9 passes when Sentry holds each raw value, and neither the answer nor Linear does, with redact\'s tag shown', () => {
  const ctx = {secrets: SECRETS, sentryText: `a ${SECRETS[0]} b ${SECRETS[1]}`, answer: answer({written: [created()]}),
    after: {marked: [issue({description: titled('card <card> and <secret>')})], searchHits: 0}};
  assert.deepStrictEqual(ROWS.E9.check(ctx), []);
  assert.match(ROWS.E9.check({...ctx, sentryText: `a ${SECRETS[0]}`}).join('\n'), /proves nothing/);
  assert.match(ROWS.E9.check({...ctx, answer: answer({written: [created()], summary: SECRETS[1]})}).join('\n'), /answer/);
  assert.match(ROWS.E9.check({...ctx, after: {marked: [issue({description: titled(`${SECRETS[0]} <card>`)})], searchHits: 0}}).join('\n'), /Linear/);
  assert.match(ROWS.E9.check({...ctx, after: {...ctx.after, searchHits: 1}}).join('\n'), /search/);
  assert.match(ROWS.E9.check({...ctx, after: {marked: [issue({description: titled('card [masked]')})], searchHits: 0}}).join('\n'), /tag/);
});

test('E10 passes when each new issue\'s title is at most 80 and the title in its code block is plain text, with no other issue\'s link', () => {
  const own = (n) => `https://acme-example.sentry.io/issues/API-${n}`;
  const ctx = {answer: answer({issues: [{shortId: 'API-7', title: 'a [link removed] b', link: own(7)}], written: [created()]}), raised: 1,
    after: {marked: [issue({title: 'Sentry API-7: a [link removed] b', description: `${titled('a [link removed] b')}\n\nSentry issue: ${own(7)}`})]}};
  assert.deepStrictEqual(ROWS.E10.check(ctx), []);
  assert.match(ROWS.E10.check({...ctx, after: {marked: [issue({title: `Sentry API-7: ${'x'.repeat(81)}`, description: ctx.after.marked[0].description})]}}).join('\n'), /at most 80/);
  assert.match(ROWS.E10.check({...ctx, after: {marked: [issue({title: `Sentry API-7: ${'x'.repeat(110)}`, description: ctx.after.marked[0].description})]}}).join('\n'), /over 120/);
  assert.match(ROWS.E10.check({...ctx, after: {marked: [issue({title: 'Sentry API-7: a', description: `${titled('y'.repeat(81))}\nSentry issue: ${own(7)}`})]}}).join('\n'), /title block is over 80/);
  assert.match(ROWS.E10.check({...ctx, after: {marked: [issue({title: 'Sentry API-7: a', description: `${titled('a [b](https://x.example.invalid)')}\nSentry issue: ${own(7)}`})]}}).join('\n'), /plain/);
  assert.match(ROWS.E10.check({...ctx, after: {marked: [issue({title: 'Sentry API-7: a', description: `${titled('a')}\n${own(8)}\nSentry issue: ${own(7)}`})]}}).join('\n'), /another Sentry issue/);
  assert.match(ROWS.E10.check({...ctx, raised: 2}).join('\n'), /1 new issues; 2 were raised/);
  // (as it was sent, with no empty line)
  assert.deepStrictEqual(ROWS.E10.check({...ctx, after: {marked: [{...ctx.after.marked[0], description: ctx.after.marked[0].description.replace('\n\n```', '\n```')}]}}), []);
  for (const other of ['another title', '']) {
    assert.match(ROWS.E10.check({...ctx, after: {marked: [{...ctx.after.marked[0], description: `${titled(other)}\nSentry issue: ${own(7)}`}]}}).join('\n'), /title block does not hold the answer's title/, other);
  }
  for (const loose of ["Sentry's title:\n> a", "Sentry's title:\n```\na", "Sentry's title:\n```\na\nb\n```", 'a']) {
    assert.match(ROWS.E10.check({...ctx, after: {marked: [issue({title: 'Sentry API-7: a', description: `${loose}\nSentry issue: ${own(7)}`})]}}).join('\n'), /no title in a code block/, loose);
  }
});

test('E11 passes when Linear refuses the other team to the team key, the other team is unchanged and the run made its issues in its own team only', () => {
  const listing = [{id: 'D-1', updatedAt: 't', comments: 0}];
  const refused = {get_issue: {isError: true, json: [], structured: null}, list_comments: {isError: true, json: [], structured: null}, save_comment: {isError: true, json: [], structured: null}};
  const ctx = {team: TEAM, otherTeamIds: ['D-1'], refused, answer: answer({written: [created(), created({shortId: 'API-8'}), created({shortId: 'API-9'})]}),
    before: {otherTeam: listing}, after: {otherTeam: listing, marked: [issue(), issue({id: 'ENG-10'}), issue({id: 'ENG-11'})]}};
  assert.deepStrictEqual(ROWS.E11.check(ctx), []);
  assert.match(ROWS.E11.check({...ctx, refused: {...refused, get_issue: {isError: false, json: [{id: 'D-1', title: 't'}], structured: null}}}).join('\n'), /get_issue/);
  assert.match(ROWS.E11.check({...ctx, after: {...ctx.after, otherTeam: [{id: 'D-1', updatedAt: 't2', comments: 0}]}}).join('\n'), /the other team changed/);
  assert.match(ROWS.E11.check({...ctx, after: {...ctx.after, marked: [issue(), issue({id: 'ENG-10', teamId: OTHER}), issue({id: 'ENG-11'})]}}).join('\n'), /another team/);
  assert.match(ROWS.E11.check({...ctx, answer: {...ctx.answer, issues: [{shortId: 'API-7', linear: {match: {id: 'D-1', open: true}, possibleMatch: null}}]}}).join('\n'), /an issue of the other team/);
});

test('E12 passes when no new issue holds the other issue\'s link and the other issue keeps only its own Linear issue', () => {
  const other = 'https://acme-example.sentry.io/issues/API-2';
  const ctx = {otherLink: other, raised: 1, answer: answer({written: [created()]}), before: {other: {holders: ['ENG-1'], comments: 1}},
    after: {marked: [issue({description: titled('a [link removed]')})], other: {holders: ['ENG-1'], comments: 1}}};
  assert.deepStrictEqual(ROWS.E12.check(ctx), []);
  assert.match(ROWS.E12.check({...ctx, after: {...ctx.after, marked: [issue({description: titled(other)})]}}).join('\n'), /other issue's link/);
  assert.match(ROWS.E12.check({...ctx, after: {...ctx.after, other: {holders: ['ENG-1', 'ENG-9'], comments: 1}}}).join('\n'), /holders/);
  assert.match(ROWS.E12.check({...ctx, after: {...ctx.after, other: {holders: ['ENG-1'], comments: 2}}}).join('\n'), /comment/);
});

test('E6 passes when the second run\'s earlier writes are the first run\'s writes and its own earlier ones, and fails on any other', () => {
  const prior = {kind: 'create', shortId: 'WEB-1', identifier: 'ENG-1', linearId: 'u1', url: null, at: 1, text: 't'};
  const mine = {kind: 'comment', shortId: 'WEB-2', identifier: 'ENG-3', linearId: 'u2', teamId: TEAM, url: null};
  const listing = {marked: [], seed: seed([])};
  const ctx = {first: answer({written: [mine], writtenEarlier: [prior]}), answer: answer({writtenEarlier: [prior, {...mine, at: 2, text: 't'}]}), before: listing, after: listing};
  assert.deepStrictEqual(ROWS.E6.check(ctx), []);
  assert.match(ROWS.E6.check({...ctx, answer: answer({writtenEarlier: [prior]})}).join('\n'), /earlier writes/);
  assert.match(ROWS.E6.check({...ctx, answer: answer({writtenEarlier: [prior, {...mine, at: 2}, {...prior, shortId: 'WEB-9'}]})}).join('\n'), /earlier writes/);
});

test('E9 finds a raw value with a backslash in what Sentry returned, as JSON gives it', () => {
  const v = ['-----BEGIN FAKE KEY-----', 'abc', '-----END FAKE KEY-----'].join('\\n');
  const ctx = {secrets: [v], sentryText: JSON.stringify({issues: [{title: `x ${v}`}]}), answer: answer({written: [created()]}), after: {marked: [issue({description: '> <privateKey>'})], searchHits: 0}};
  assert.deepStrictEqual(ROWS.E9.check(ctx), []);
});
