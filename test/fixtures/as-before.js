'use strict';
// The issues the filing tool wrote before `file` (Matt, 12-17): every one the read phase decided to create, a closed
// match seen again included, never a possible match, and every open match it decided to comment on (a run given ids
// writes for them alone, comments included: Matt, 12-17). Rows written before `file` name these, so each row keeps what
// it tests; test/file-input.test.js pins what is written without them.
const asBefore = (read) => read.decisions.filter((d) => ['create', 'createSeenAgain', 'comment'].includes(d.action)).map((d) => d.shortId);

module.exports = {asBefore};
