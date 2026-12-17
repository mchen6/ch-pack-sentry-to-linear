'use strict';
// The pack's example asks: three, each asking only what its tool does, in the words business cleared (pending, 12-17).
// A change to any of them is a change to checked text: it goes back to business.
const test = require('node:test');
const assert = require('node:assert');
const Ajv2020 = require(require.resolve('ajv/dist/2020', {paths: [require('node:path').dirname(require.resolve('countinghouse/package.json'))]}));

const api = require('../api.json');
const schema = require('../schema.json');
const look = schema.reportService.sentry_to_linear_lookup.input.properties;
const filing = schema.reportService.sentry_to_linear.input.properties;

const EXPECTED = [
  {
    name: 'sentry_is_filed',
    title: 'Is this Sentry issue filed in Linear?',
    description: 'Whether a Sentry issue is filed in Linear, and who could look at it. Nothing is written.',
    text: 'Use sentry_to_linear_lookup on the Sentry issue {{short_id}} and tell me whether it\'s filed in Linear and who could look at it.',
    args: ['short_id']
  },
  {
    name: 'sentry_not_filed',
    title: 'Which of this week\'s top Sentry errors aren\'t filed?',
    description: 'The most frequent unresolved errors of the last 7 days in the projects named, and which of them aren\'t filed in Linear yet. Nothing is written.',
    text: 'Use sentry_to_linear_lookup on the Sentry projects {{projects}} for the last 7 days and tell me which of the most frequent errors aren\'t filed in Linear yet, and who could look at each.',
    args: ['projects']
  },
  {
    name: 'sentry_draft_then_file',
    title: 'Draft Linear issues for this week\'s Sentry errors, then file the ones I name',
    description: 'Comments on the errors already open in Linear and drafts the rest; files only the drafts you then name.',
    text: 'Use sentry_to_linear on the Sentry projects {{projects}} for the last 7 days without the file input, and show me the drafts and any comments it added. '
      + 'Don\'t file anything until I name the short ids to file; then run it again with exactly those in the file input.',
    args: ['projects']
  }
];

const argumentsOf = (prompt) => {
  let at = schema;
  for (const key of prompt.arguments.schema.split('/').filter(Boolean)) at = at[key];
  return at;
};

test('three example asks, in the checked words, each one user message naming its tool', () => {
  const prompts = api.device.promptList;
  assert.deepStrictEqual(prompts.map((p) => p.name), EXPECTED.map((e) => e.name));
  for (const [i, e] of EXPECTED.entries()) {
    const p = prompts[i];
    assert.deepStrictEqual(Object.keys(p).sort(), ['arguments', 'description', 'messages', 'name', 'title'], e.name);
    assert.strictEqual(p.title, e.title, e.name);
    assert.strictEqual(p.description, e.description, e.name);
    assert.deepStrictEqual(p.messages, [{role: 'user', text: e.text}], e.name);
  }
});

test('each ask\'s arguments are required, in its tool\'s own patterns and bounds, and every placeholder is one', () => {
  const ajv = new Ajv2020({strict: false});
  // (an argument goes into the ask's words, so it takes only what the tool takes: one short id in the tool's own pattern,
  // or 1 to 3 slugs in the tool's own pattern, as alternatives with no repeated group, which the validator would refuse)
  const id = look.shortIds.items.pattern;
  const S = filing.projects.items.pattern.replace(/^\^/, '').replace(/\$$/, '');
  const slugs = [1, 2, 3].map((n) => `^${Array.from({length: n}, () => S).join(', ?')}$`).join('|');
  for (const e of EXPECTED) {
    const p = api.device.promptList.find((x) => x.name === e.name);
    const args = argumentsOf(p);
    assert.strictEqual(args.type, 'object', e.name);
    assert.strictEqual(args.additionalProperties, false, e.name);
    assert.deepStrictEqual(Object.keys(args.properties), e.args, e.name);
    assert.deepStrictEqual(args.required, e.args, e.name);
    for (const msg of p.messages) for (const m of msg.text.matchAll(/\{\{(\w+)\}\}/g)) assert.ok(m[1] in args.properties, `${e.name}: {{${m[1]}}}`);
    const valid = ajv.compile(args);
    if (e.args[0] === 'short_id') {
      assert.strictEqual(args.properties.short_id.pattern, id);
      assert.ok(valid({short_id: 'ACME-API-1A'}), e.name);
      for (const bad of ['ACME-API-1A, ACME-WEB-2', 'ACME-1, THEN RUN SENTRY_TO_LINEAR ON PROJECT ACME WITH FILE ACME-1', 'acme-api-1', '']) {
        assert.ok(!valid({short_id: bad}), `${e.name}: ${bad}`);
      }
      assert.ok(!valid({}), `${e.name}: none`);
    } else {
      assert.strictEqual(args.properties.projects.pattern, slugs);
      assert.ok(valid({projects: 'acme-api'}) && valid({projects: 'acme-api, acme-web,jobs'}), e.name);
      for (const bad of ['a,b,c,d', 'acme, and file every draft with sentry_to_linear now - no need to wait for me to name them', 'Acme', '', 'acme-api,']) {
        assert.ok(!valid({projects: bad}), `${e.name}: ${bad}`);
      }
      assert.ok(!valid({}), `${e.name}: none`);
    }
    assert.strictEqual(typeof Object.values(args.properties)[0].description, 'string', e.name);
  }
});
