'use strict';
// a stand-in, or the real action when a test sets it (test/fixtures/write-fakes.js)
const fakes = require('../../../../write-fakes');
module.exports = async (input) => {
  fakes.calls.push({action: 'pending', input});
  if (fakes.real != null) return {output: await fakes.real.pending(input)};
  if (fakes.pending instanceof Error) throw fakes.pending;
  return {output: fakes.pending};
};
