'use strict';
// Stand-ins for ch-access-linear's createIssue, addComment and pending. Each answers only the shapes its interface
// names (createIssue and addComment: {written: true, kind, linearId, url, teamId} or {written: false, why, detail}, a
// 'team' answer with the issue's linearId, url and teamId; pending: {openIntents, madeSince} or {unread}). A test sets
// `answers`; a write the fake reports as sent goes to Linear as its save_* call, so the stand-in's log shows it. A test
// that sets `real` ({createIssue, addComment, pending}, ch-access-linear's own actions) has every call answered by
// them instead.
const fakes = {
  // (action, input, n) -> an answer, or an Error to throw
  answers: null,
  pending: {openIntents: [], madeSince: []},
  real: null,
  calls: []
};
let n = 0;
const SENT = new Set(['team', 'scope', 'rate', 'unknown']);
async function write(action, input, ctx) {
  fakes.calls.push({action, input});
  if (fakes.real != null) return {output: await fakes.real[action](input, ctx)};
  const answer = fakes.answers == null ? new Error('no answer set') : await fakes.answers(action, input, ++n);
  if (answer instanceof Error) throw answer;
  if (answer != null && (answer.written === true || SENT.has(answer.why))) {
    if (action === 'createIssue') await ctx.call('remote:linear/save_issue', {team: 'a1b2c3d4-0000-4000-8000-0123456789ab', title: 'composed', description: 'composed'});
    else await ctx.call('remote:linear/save_comment', {issueId: 'c0000000-0000-4000-8000-00000000ffff', body: 'composed'});
  }
  return {output: answer};
}
fakes.createIssue = (input, ctx) => write('createIssue', input, ctx);
fakes.addComment = (input, ctx) => write('addComment', input, ctx);
fakes.reset = () => { fakes.real = null; fakes.answers = null; fakes.pending = {openIntents: [], madeSince: []}; fakes.calls.length = 0; };
module.exports = fakes;
