'use strict';
// The issues the filing tool created before `file` (Matt, 12-17): every one the read phase decided to create, a closed
// match seen again included, never a possible match. Rows written before `file` name these, so each row keeps what it
// tests; test/file-input.test.js pins what is created without them.
const asBefore = (read) => read.decisions.filter((d) => d.action === 'create' || d.action === 'createSeenAgain').map((d) => d.shortId);

module.exports = {asBefore};
