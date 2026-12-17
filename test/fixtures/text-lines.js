'use strict';
// A text file's lines as the tests pin them: a Windows checkout gives CRLF line endings (git's autocrlf; .gitattributes
// keeps only the pinned code files LF), so CRLF is read as LF before the lines are split.
const fs = require('node:fs');

const linesOf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n');

module.exports = {linesOf};
