'use strict';
// Possible matches: each rule with a hit and a near miss; an issue a person closed, or of another team, is never one.
const test = require('node:test');
const assert = require('node:assert');
const {possibleOf} = require('../lib/possible');

const TEAM = 'a1b2c3d4-0000-4000-8000-0123456789ab';
const LINK = 'https://acme-example.sentry.io/issues/ACME-API-1';
let n = 0;
const item = (over = {}) => ({uuid: `c0000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, id: 'ENG-7', teamId: TEAM, title: 'Unrelated',
  description: '', statusType: 'started', archivedAt: null, ...over});
const ask = (items, over = {}) => possibleOf(items, {team: TEAM, link: LINK, shortId: 'ACME-API-1', title: 'TimeoutError: upstream request exceeded deadline',
  frame: {file: 'src/orders/checkout.js', function: 'submitOrder', line: 3}, ...over});

test('the short id as a whole token, in any case, is a possible match; inside a longer id it is not', () => {
  assert.deepStrictEqual(ask([item({title: 'Checkout broken (acme-api-1)'})]), {kind: 'possible', id: 'ENG-7', by: 'shortId'});
  assert.deepStrictEqual(ask([item({title: 'Fixed in ACME-API-12'}), item({description: 'see XACME-API-1'})]), {kind: 'none'});
});

test('a link to the issue in another form than the exact one still holds its short id: a possible match', () => {
  assert.deepStrictEqual(ask([item({description: 'Seen in Sentry: https://acme-example.sentry.io/organizations/acme-example/issues/ACME-API-1/'})]), {kind: 'possible', id: 'ENG-7', by: 'shortId'});
});

test('the exact link is a possible match too', () => {
  assert.deepStrictEqual(ask([item({description: `[${LINK}](<${LINK}>)`})]), {kind: 'possible', id: 'ENG-7', by: 'link'});
});

test('the same error in words needs most of the title\'s words and the frame\'s file name or function', () => {
  const words = 'Upstream request exceeded the deadline: timeouterror';
  assert.deepStrictEqual(ask([item({title: words, description: 'in submitOrder'})]), {kind: 'possible', id: 'ENG-7', by: 'words'});
  assert.deepStrictEqual(ask([item({title: words, description: 'during checkout.js'})]), {kind: 'possible', id: 'ENG-7', by: 'words'});
  assert.deepStrictEqual(ask([item({title: words, description: 'no file or function named'})]), {kind: 'none'}, 'words alone');
  assert.deepStrictEqual(ask([item({title: 'Upstream request slow', description: 'in submitOrder'})]), {kind: 'none'}, 'too few words');
});

test('an issue canceled, a duplicate, archived, of another team or not of an issue\'s shape is never a possible match', () => {
  const t = {title: 'About ACME-API-1'};
  for (const over of [{statusType: 'canceled'}, {statusType: 'duplicate'}, {archivedAt: '2026-11-01T00:00:00Z'},
    {teamId: 'f1b2c3d4-0000-4000-8000-0123456789ab'}, {teamId: undefined}, {uuid: 'ENG-7'}]) {
    assert.deepStrictEqual(ask([item({...t, ...over})]), {kind: 'none'}, JSON.stringify(over));
  }
  assert.deepStrictEqual(ask([item({...t, statusType: 'completed'})]), {kind: 'possible', id: 'ENG-7', by: 'shortId'}, 'a completed one is');
});

test('a possible match with no id the answer can name is undecided, never none', () => {
  assert.deepStrictEqual(ask([item({title: 'About ACME-API-1', id: 'eng-7'})]), {kind: 'undecided'});
  assert.deepStrictEqual(ask([item({title: 'About ACME-API-1', id: null})]), {kind: 'undecided'});
});

test('a possible match says which rule found it: the link, the short id, or the title\'s words with the file or function', () => {
  const words = 'TimeoutError upstream request exceeded deadline';
  assert.deepStrictEqual(ask([item({description: `see ${LINK}`})]).by, 'link');
  assert.deepStrictEqual(ask([item({title: 'Checkout broken (acme-api-1)'})]).by, 'shortId');
  assert.deepStrictEqual(ask([item({description: 'Seen in Sentry: https://acme-example.sentry.io/organizations/acme-example/issues/ACME-API-1/'})]).by, 'shortId');
  assert.deepStrictEqual(ask([item({title: words, description: 'in submitOrder'})]).by, 'words');
  // (no rule, no reason)
  assert.deepStrictEqual(ask([item()]), {kind: 'none'});
});
