'use strict';
// The workspace's issue count from list_issues answers, one per team (archived issues included): a number, or the
// reason there isn't one.
const test = require('node:test');
const assert = require('node:assert');
const {total} = require('../count');

const page = (n, hasNextPage = false) => ({isError: false, json: [{issues: Array.from({length: n}, (_, i) => ({id: `X-${i}`})), hasNextPage}]});

test('the total is the sum of each team\'s issues', () => {
  assert.deepStrictEqual(total([page(3), page(0), page(12)]), {issues: 15});
});

test('a team whose list has a next page gives no total', () => {
  assert.match(total([page(3), page(250, true)]).refused, /more than one page/);
});

test('a refused or unreadable list gives no total', () => {
  assert.match(total([page(3), {isError: true, json: []}]).refused, /refused/);
  assert.match(total([{isError: false, json: [{issues: 'x', hasNextPage: false}]}]).refused, /no issue list/);
  assert.match(total([{isError: false, json: [{issues: []}]}]).refused, /hasNextPage/);
});

test('no teams gives no total', () => {
  assert.match(total([]).refused, /no team/);
});
