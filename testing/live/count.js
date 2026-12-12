'use strict';
// The test workspace's issue count (the driver stops at 200; Linear's free plan holds 250 issues): one list_issues
// answer per team, archived issues included, each within one page. Gives {issues} or {refused: why}.

function total(answers) {
  if (answers.length === 0) return {refused: 'no team was listed'};
  let issues = 0;
  for (const a of answers) {
    if (a.isError !== false) return {refused: 'a team\'s list was refused or not read'};
    const body = a.json.find((j) => j != null && typeof j === 'object' && Object.hasOwn(j, 'issues'));
    if (body == null || !Array.isArray(body.issues)) return {refused: 'a team\'s answer holds no issue list'};
    if (typeof body.hasNextPage !== 'boolean') return {refused: 'a team\'s answer holds no hasNextPage boolean'};
    if (body.hasNextPage) return {refused: 'a team\'s list runs to more than one page'};
    issues += body.issues.length;
  }
  return {issues};
}

module.exports = {total};
