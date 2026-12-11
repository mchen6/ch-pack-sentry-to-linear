'use strict';
// The action's schemas from schema.json, compiled once by ajv under JSON Schema 2020-12, as the runtime validates
// them. `checked(output)` fails the test that built an answer the output schema refuses: the runtime would answer
// that call with an error in place of the answer, after its writes were made.
const assert = require('node:assert');
const Ajv2020 = require('ajv/dist/2020');
const schema = require('../../schema.json');

const ajv = new Ajv2020({allErrors: true, strict: false});
const action = schema.reportService.sentry_to_linear;
const output = ajv.compile(action.output);
const input = ajv.compile(action.input);

function checked(answer) {
  assert.ok(output(answer), `the answer is outside the output schema: ${ajv.errorsText(output.errors)}`);
  return answer;
}

module.exports = {checked, input, output, schema};
