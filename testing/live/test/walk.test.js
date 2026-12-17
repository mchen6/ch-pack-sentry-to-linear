'use strict';
// The walk's rows. K2, the filing run again at once with no file: no write and no create attempted; the filing run's creates
// listed as earlier writes with the stored, cut url; and failed holding the storeYoung line or the dup line, nothing else.
const test = require('node:test');
const assert = require('node:assert');
const {WALK} = require('../walk');
const {failedText} = require('../../../lib/texts');

const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
const answer = (over = {}) => ({issues: [], written: [], writtenEarlier: [], failed: [], mayHaveBeenMade: [], drafted: [], ...over});
const full = (id) => `https://linear.app/acme-example/issue/${id}/sentry-api-7-typeerror-boom`;
const cut = (id) => `https://linear.app/acme-example/issue/${id}`;
const made = (id, shortId) => ({kind: 'create', shortId, identifier: id, linearId: `u-${id}`, teamId: TEAM, url: full(id)});
const earlier = (id, shortId) => ({kind: 'create', shortId, identifier: id, linearId: `u-${id}`, url: cut(id), at: 1, text: 't'});
const young = (shortId) => ({kind: 'comment', why: 'cap', cap: 'storeYoung', shortId, text: failedText({why: 'cap', cap: 'storeYoung'})});
const dup = (shortId) => ({kind: 'create', why: 'dup', shortId, text: failedText({why: 'dup', kind: 'create'})});

const first = answer({written: [made('EXA-7', 'API-1'), made('EXA-8', 'API-2')]});
// (Linear has indexed run 1's issues: the first comment fails as the store is young, the rest are drafted without a call)
const pass = answer({writtenEarlier: [earlier('EXA-7', 'API-1'), earlier('EXA-8', 'API-2')], failed: [young('API-1')], drafted: [{shortId: 'API-2', why: 'capped', text: 't'}]});

const notNamed = (shortId) => ({shortId, why: 'notNamed', text: 't'});

test('K2 passes with the earlier writes cut and the storeYoung line, or with no failed line and the two drafted as not named', () => {
  assert.deepStrictEqual(WALK.K2.check({first, answer: pass}), []);
  // (Linear's search hasn't indexed run 1's issues yet: under (d') each is a new issue not named, drafted before any call)
  assert.deepStrictEqual(WALK.K2.check({first, answer: {...pass, failed: [], drafted: [notNamed('API-1'), notNamed('API-2')]}}), []);
});

test('K2 fails on a create anywhere: a dup line is a create attempted, which a run with no file must never make', () => {
  const lines = (a) => WALK.K2.check({first, answer: a}).join('\n');
  assert.match(lines({...pass, failed: [dup('API-1')]}), /the run again attempted a create/);
  assert.match(lines({...pass, mayHaveBeenMade: [{kind: 'create', shortId: 'API-1', text: 't'}]}), /the run again attempted a create/);
  assert.match(lines({...pass, failed: [], drafted: [notNamed('API-1')]}), /API-2 is neither drafted nor in the storeYoung line/);
});

test('K2 fails on any write, a missing or full earlier url, no failed line, or another line', () => {
  const lines = (a) => WALK.K2.check({first, answer: a}).join('\n');
  assert.match(lines({...pass, written: [made('EXA-9', 'API-3')]}), /the run again wrote 1/);
  assert.match(lines({...pass, writtenEarlier: [earlier('EXA-7', 'API-1')]}), /EXA-8 is not listed as an earlier write with its stored, cut url/);
  assert.match(lines({...pass, writtenEarlier: [earlier('EXA-7', 'API-1'), {...earlier('EXA-8', 'API-2'), url: full('EXA-8')}]}), /EXA-8 is not listed as an earlier write with its stored, cut url/);
  assert.match(lines({...pass, failed: [young('API-1'), {kind: 'comment', why: 'cap', cap: 'comments', shortId: 'API-2', text: failedText({why: 'cap', cap: 'comments'})}]}), /another failed line: comment cap comments/);
  assert.match(lines({...pass, failed: [{...young('API-1'), text: 'other words'}]}), /another failed line/);
});

const SECRET = ['fake', 'walk', 'secret', '1'].join('-');
const k1 = (over = {}) => ({raised: 1, answer: answer({written: [made('EXA-7', 'API-1')]}), secrets: [SECRET], sentryText: JSON.stringify({t: `x ${SECRET}`}),
  after: {marked: [{id: 'EXA-7', title: 'Sentry API-1: x <secret>', description: 'Sentry\'s title:\n```\nx <secret>\n```'}], searchHits: 0}, ...over});

test('K1 passes on new issues, a masked secret and no comment decided', () => {
  assert.deepStrictEqual(WALK.K1.check(k1()), []);
});

test('K1 fails with fewer new issues than errors raised, and says both numbers and each error without one, with the answer\'s line for it', () => {
  const sentry = (...ids) => JSON.stringify({issues: ids.map((shortId) => ({shortId, title: `x ${SECRET}`}))});
  const two = (over) => WALK.K1.check(k1({raised: 2, sentryText: sentry('API-1', 'API-2'), ...over}));
  const written = [made('EXA-7', 'API-1')];
  for (const k of ['failed', 'drafted', 'mayHaveBeenMade']) {
    assert.deepStrictEqual(two({answer: answer({written, [k]: [{shortId: 'API-2', text: `the line of ${k}`}]})}), [`Linear shows 1 new issue for the 2 errors raised. Without one: API-2 (the line of ${k}).`]);
  }
  assert.deepStrictEqual(two({}), ['Linear shows 1 new issue for the 2 errors raised. Without one: API-2 (the pack\'s answer doesn\'t name it).']);
  assert.deepStrictEqual(two({sentryText: sentry('API-1')}), ['Linear shows 1 new issue for the 2 errors raised. Sentry\'s search lists only 1 of them.']);
  assert.ok(two({answer: answer(), after: {marked: [], searchHits: 0}}).includes('Linear shows 0 new issues for the 2 errors raised. Without one: API-1 (the pack\'s answer doesn\'t name it), API-2 (the pack\'s answer doesn\'t name it).'));
  const {marked} = k1().after;
  const what = 'Linear couldn\'t be read for it';
  assert.deepStrictEqual(two({answer: answer({written, coverage: {notChecked: [{shortId: 'API-2', what}]}})}), [`Linear shows 1 new issue for the 2 errors raised. Without one: API-2 (${what}).`]);
  // (an error has one when Linear shows it, whatever the answer says of it; API-1 isn't API-12)
  const unsure = answer({mayHaveBeenMade: [{kind: 'create', shortId: 'API-1', text: 'not confirmed'}], drafted: [{shortId: 'API-12', text: 'writing stopped'}]});
  assert.ok(two({answer: unsure, sentryText: sentry('API-1', 'API-12')}).includes('Linear shows 1 new issue for the 2 errors raised. Without one: API-12 (writing stopped).'));
  assert.ok(two({answer: unsure, sentryText: sentry('API-1', 'API-12'), after: {marked: [{...marked[0], title: `Sentry API-12: ${marked[0].title}`}], searchHits: 0}})
    .includes('Linear shows 1 new issue for the 2 errors raised. Without one: API-1 (not confirmed).'));
  assert.ok(two({answer: answer({written: [...written, made('EXA-8', 'API-2')]})}).includes('Linear shows 1 new issue for the 2 errors raised. Without one: API-2 (the pack\'s answer doesn\'t name it).'));
  assert.ok(WALK.K1.check(k1({after: {marked: [marked[0], marked[0]], searchHits: 0}})).includes('Linear shows 2 new issues for the 1 error raised.'));
});

test('K1 fails on no create, a comment written, a raw value shown, or none masked', () => {
  const lines = (c) => WALK.K1.check(c).join('\n');
  assert.match(lines(k1({answer: answer(), after: {marked: []}})), /created no issue/);
  assert.match(lines(k1({answer: answer({written: [made('EXA-7', 'API-1'), {kind: 'comment', shortId: 'API-2', identifier: 'EXA-3', linearId: 'u', teamId: TEAM, url: null}]})})), /wrote a comment/);
  assert.match(lines(k1({after: {marked: [{id: 'EXA-7', title: 't', description: `> ${SECRET} <secret>`}]}})), /raw value is in the answer or in Linear/);
  assert.match(lines(k1({after: {marked: [{id: 'EXA-7', title: 't', description: '> x'}]}})), /no new issue shows a masked value/);
  assert.match(lines(k1({sentryText: '{}'})), /proves nothing/);
});

test('K1 fails when the filing run decided a comment: an open match, or a comment in any list', () => {
  const lines = (c) => WALK.K1.check(c).join('\n');
  const openIssue = {shortId: 'API-2', link: 'l', linear: {match: {id: 'EXA-3', open: true}, possibleMatch: null}};
  assert.match(lines(k1({answer: answer({written: [made('EXA-7', 'API-1')], issues: [openIssue], failed: [young('API-2')]})})), /the filing run decided a comment/);
  assert.match(lines(k1({answer: answer({written: [made('EXA-7', 'API-1')], mayHaveBeenMade: [{shortId: 'API-2', kind: 'comment', from: 'x'}]})})), /the filing run decided a comment/);
  assert.deepStrictEqual(WALK.K1.check(k1({answer: answer({written: [made('EXA-7', 'API-1')], issues: [{...openIssue, linear: {match: {id: 'EXA-3', open: false}, possibleMatch: null}}]})})), []);
});

const {raisedSecrets} = require('../walk');
const shape = (line, secret) => ({line, secret});
const SH = [shape('k1=aaaa', 'aaaa'), shape('k2=bbbb', 'bbbb'), shape('plain cccc', 'cccc')];
const masks = (sh) => sh.line.includes('=');
const tagsOf = (sh) => [`<${sh.line.split('=')[0]}>`];

test('the walk\'s raw values are the secrets of the lines its raised entries hold that redact masks', () => {
  const entries = [{n: 5, message: 'k1=aaaa | plain cccc'}, {n: 12, message: 'k2=bbbb'}];
  assert.deepStrictEqual(raisedSecrets({entries, shapes: SH, masks, tagsOf}), {secrets: ['aaaa', 'bbbb'], tags: ['<k1>', '<k2>']});
});

test('the walk is refused when a raised entry holds no line redact masks, or no entry is raised', () => {
  const entries = [{n: 5, message: 'k1=aaaa'}, {n: 12, message: 'plain cccc'}];
  assert.deepStrictEqual(raisedSecrets({entries, shapes: SH, masks, tagsOf}), {refused: 'entry 12 of the walk\'s set holds no secret line that redact masks'});
  assert.deepStrictEqual(raisedSecrets({entries: [], shapes: SH, masks, tagsOf}), {refused: 'the walk\'s set raises no entry'});
});

test('K1 fails when a search of the team finds a raw value', () => {
  assert.match(WALK.K1.check(k1({after: {marked: k1().after.marked, searchHits: 2}})).join('\n'), /a search of the team for the values found 2 issues/);
});

test('K2 passes when the filing run\'s url was not in Linear\'s shape and the earlier write lists it as no url', () => {
  const odd = answer({written: [{...made('EXA-7', 'API-1'), url: null}, made('EXA-8', 'API-2')]});
  const later = {...pass, writtenEarlier: [{...earlier('EXA-7', 'API-1'), url: null}, earlier('EXA-8', 'API-2')]};
  assert.deepStrictEqual(WALK.K2.check({first: odd, answer: later}), []);
  assert.match(WALK.K2.check({first: odd, answer: {...later, writtenEarlier: [earlier('EXA-7', 'API-1'), earlier('EXA-8', 'API-2')]}}).join('\n'), /EXA-7 is not listed as an earlier write with its stored, cut url/);
});

test('K2 fails when no earlier write has a link to open', () => {
  const odd = answer({written: [{...made('EXA-7', 'API-1'), url: null}]});
  const later = {...pass, writtenEarlier: [{...earlier('EXA-7', 'API-1'), url: null}]};
  assert.deepStrictEqual(WALK.K2.check({first: odd, answer: later}), ['no earlier write has a link to open']);
  assert.deepStrictEqual(WALK.K2.check({first: answer(), answer: {...pass, writtenEarlier: []}}), ['no earlier write has a link to open']);
});

test('the walk\'s tags are the masked kinds of the lines its raised entries hold, each once, in order, and follow the entries', () => {
  assert.deepStrictEqual(raisedSecrets({entries: [{n: 5, message: 'k2=bbbb k1=aaaa'}, {n: 12, message: 'k1=aaaa'}], shapes: SH, masks, tagsOf}).tags, ['<k1>', '<k2>']);
  assert.deepStrictEqual(raisedSecrets({entries: [{n: 7, message: 'k2=bbbb'}], shapes: SH, masks, tagsOf}).tags, ['<k2>']);
});

// K0, the look before any filing: it lists exactly the errors raised, each not filed, and writes nothing
const looked = (ids, over = {}) => ({issues: ids.map((shortId) => ({shortId, title: `x [mk]`, filed: {answer: 'no'}})), couldntTell: [], coverage: {issuesListed: ids.length, notChecked: []},
  summary: 's', ...over});
const k0 = (over = {}) => ({raised: 2, raisedIds: ['API-1', 'API-2'], answer: looked(['API-1', 'API-2']), before: {marked: []}, after: {marked: []}, ...over});

test('K0 passes when the look lists exactly the errors raised, each not filed, and Linear holds no issue of the run', () => {
  assert.deepStrictEqual(WALK.K0.check(k0()), []);
});

test('K0 fails on a third issue, a raised error filed or not listed, an issue it couldn\'t tell, or a Linear issue of the run', () => {
  const lines = (over) => WALK.K0.check(k0(over)).join('\n');
  assert.match(lines({answer: looked(['API-1', 'API-2', 'API-3'])}), /the look lists 3 issues for the 2 errors raised/);
  assert.match(lines({answer: looked(['API-1'])}), /API-2, raised, is not in the look/);
  const filed = looked(['API-1', 'API-2']);
  filed.issues[1].filed = {answer: 'possibly', linear: {id: 'EXA-3'}, by: 'words'};
  assert.match(lines({answer: filed}), /API-2 is not said not filed/);
  assert.match(lines({answer: looked(['API-1', 'API-2'], {couldntTell: [{shortId: 'API-9', why: 'tie'}]})}), /the look couldn't tell 1/);
  assert.match(lines({raisedIds: ['API-1']}), /Sentry lists 1 of the 2 errors raised/);
  assert.match(lines({after: {marked: [{id: 'EXA-1'}]}}), /Linear holds 1 issue with the run's marker after the look/);
});

test('K1 creates exactly the ids it named: one more, or one fewer, fails', () => {
  const two = answer({written: [made('EXA-7', 'API-1'), made('EXA-8', 'API-2')]});
  assert.match(WALK.K1.check(k1({file: ['API-1'], answer: two})).join('\n'), /created API-2, which it wasn't given in file/);
  assert.deepStrictEqual(WALK.K1.check(k1({file: ['API-1']})), []);
});
