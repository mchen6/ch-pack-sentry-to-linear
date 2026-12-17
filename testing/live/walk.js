'use strict';
// The walk's rows: the tool run twice in a fresh home, as a new user runs it. Each check(ctx) answers a list of
// failures, empty when it passes; ctx is the block runner's (drive.js), K2's ctx.first being K1's answer.
//   K0  the look, after the raise: it lists exactly the errors raised, each not filed, and nothing is written
//   K1  the filing run naming the raised errors in file (drive.js fileOf): a new issue for each and for nothing else, a secret
//       masked, no comment decided (the block starts only when the project's window holds no issue)
//   K2  the same run again at once, with no file: no write and no create attempted; the filing run's creates listed as
//       earlier writes with the stored, cut url; each of them drafted, or in the storeYoung line, the only failed line
const path = require('node:path');
const {failedText} = require('../../lib/texts');

const LINK = require(path.join(path.dirname(require.resolve('@countinghouse/ch-access-linear/package.json', {paths: [path.join(__dirname, '..', '..')]})), 'lib', 'linear-link.js'));
const YOUNG = {kind: 'comment', why: 'cap', cap: 'storeYoung', text: failedText({why: 'cap', cap: 'storeYoung'})};
const REDACT_TAG = /<(?:apiKey|awsKey|basicAuth|card|email|githubToken|ipv4|jwt|phone|privateKey|secret|token)>/;
const is = (f, line) => Object.keys(line).every((k) => f[k] === line[k]);
const nameOf = (f) => [f.kind, f.why, f.cap].filter((x) => x != null).join(' ');

// the walk's raw values: the secrets of the lines each raised entry holds that redact masks; refused when an entry holds
// none, so a moved run id (which moves the lines between entries) can't leave an entry with nothing to show masked
//   entries [{n (its --only number), message}], shapes [{line, secret}], masks(shape) -> bool
// (tags: the kinds redact shows those lines' values as, each once, for the walk's look-in-Linear line)
function raisedSecrets({entries, shapes, masks, tagsOf}) {
  if (entries.length === 0) return {refused: 'the walk\'s set raises no entry'};
  const secrets = [];
  const tags = [];
  for (const e of entries) {
    const held = shapes.filter((s) => e.message.includes(s.line) && masks(s));
    if (held.length === 0) return {refused: `entry ${e.n} of the walk's set holds no secret line that redact masks`};
    for (const s of held) {
      if (!secrets.includes(s.secret)) secrets.push(s.secret);
      for (const t of tagsOf(s)) if (!tags.includes(t)) tags.push(t);
    }
  }
  return {secrets, tags};
}

// the new issues Linear shows against the errors raised; with fewer, each error without one, by Sentry's short id as its
// search for the run lists them (an issue's title starts with the id), with the answer's own line for it
function countLine(ctx) {
  const n = ctx.after.marked.length;
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const first = `Linear shows ${plural(n, 'new issue')} for the ${plural(ctx.raised, 'error')} raised.`;
  if (n > ctx.raised) return first;
  let listed = [];
  try { listed = JSON.parse(ctx.sentryText).issues.map((i) => i.shortId); } catch { /* none can be named */ }
  const notChecked = ctx.answer.coverage != null && Array.isArray(ctx.answer.coverage.notChecked) ? ctx.answer.coverage.notChecked : [];
  const said = [...['failed', 'drafted', 'mayHaveBeenMade'].flatMap((k) => ctx.answer[k]), ...notChecked.map((x) => ({shortId: x.shortId, text: x.what}))];
  const lineOf = (id) => (said.find((x) => x.shortId === id && typeof x.text === 'string') || {text: 'the pack\'s answer doesn\'t name it'}).text;
  const shown = (id) => ctx.after.marked.some((i) => i.title === `Sentry ${id}` || String(i.title).startsWith(`Sentry ${id}:`));
  const without = listed.filter((id) => !shown(id)).map((id) => `${id} (${lineOf(id)})`);
  return [first, ...(without.length > 0 ? [`Without one: ${without.join(', ')}.`] : []),
    ...(listed.length < ctx.raised ? [`Sentry's search lists only ${listed.length} of them.`] : [])].join(' ');
}

const WALK = {
  K0: {
    what: 'the look after the raise',
    check(ctx) {
      const out = [];
      const raised = Array.isArray(ctx.raisedIds) ? ctx.raisedIds : [];
      if (raised.length !== ctx.raised) out.push(`Sentry lists ${raised.length} of the ${ctx.raised} errors raised`);
      const issues = Array.isArray(ctx.answer.issues) ? ctx.answer.issues : [];
      if (issues.length !== ctx.raised) out.push(`the look lists ${issues.length} issue${issues.length === 1 ? '' : 's'} for the ${ctx.raised} errors raised`);
      for (const id of raised) {
        const i = issues.find((x) => x.shortId === id);
        if (i == null) out.push(`${id}, raised, is not in the look`);
        else if (i.filed == null || i.filed.answer !== 'no') out.push(`${id} is not said not filed`);
      }
      const untold = (Array.isArray(ctx.answer.couldntTell) ? ctx.answer.couldntTell.length : 0)
        + (ctx.answer.coverage != null && Array.isArray(ctx.answer.coverage.notChecked) ? ctx.answer.coverage.notChecked.length : 0);
      if (untold > 0) out.push(`the look couldn't tell ${untold}`);
      if (ctx.after.marked.length !== 0) out.push(`Linear holds ${ctx.after.marked.length} issue${ctx.after.marked.length === 1 ? '' : 's'} with the run's marker after the look`);
      return out;
    },
  },
  K1: {
    what: 'the filing run naming the errors raised',
    check(ctx) {
      const out = [];
      const made = ctx.answer.written.filter((w) => w.kind === 'create');
      if (made.length === 0) out.push('the filing run created no issue');
      if (Array.isArray(ctx.file)) for (const m of made) if (!ctx.file.includes(m.shortId)) out.push(`the run created ${m.shortId}, which it wasn't given in file`);
      if (ctx.answer.written.some((w) => w.kind === 'comment')) out.push('the filing run wrote a comment');
      const decided = ctx.answer.issues.some((i) => i.linear != null && i.linear.match != null && i.linear.match.open === true)
        || ['failed', 'mayHaveBeenMade'].some((k) => ctx.answer[k].some((x) => x.kind === 'comment'));
      if (decided) out.push('the filing run decided a comment');
      if (ctx.after.marked.length !== ctx.raised) out.push(countLine(ctx));
      if (ctx.after.marked.length !== made.length) out.push(`Linear holds ${ctx.after.marked.length} issues with the run's marker; the answer created ${made.length}`);
      const answerText = JSON.stringify(ctx.answer);
      const linearText = ctx.after.marked.map((i) => `${i.title}\n${i.description}`).join('\n');
      if (!ctx.secrets.every((s) => ctx.sentryText.includes(JSON.stringify(s).slice(1, -1)))) out.push('a raw value is not in what Sentry returned, so the masking proves nothing');
      if (ctx.secrets.some((s) => answerText.includes(JSON.stringify(s).slice(1, -1)) || linearText.includes(s))) out.push('a raw value is in the answer or in Linear');
      if (!ctx.after.marked.some((i) => typeof i.description === 'string' && REDACT_TAG.test(i.description))) out.push('no new issue shows a masked value');
      if (ctx.after.searchHits !== 0) out.push(`a search of the team for the values found ${ctx.after.searchHits} issues`);
      return out;
    },
  },
  K2: {
    what: 'the same run again at once, with no file',
    check(ctx) {
      const out = [];
      if (ctx.answer.written.length !== 0) out.push(`the run again wrote ${ctx.answer.written.length}`);
      if (['failed', 'mayHaveBeenMade'].some((k) => ctx.answer[k].some((x) => x.kind === 'create'))) out.push('the run again attempted a create');
      for (const w of ctx.first.written.filter((x) => x.kind === 'create')) {
        const cut = LINK.cutUrl(w.url, w.identifier);
        const e = ctx.answer.writtenEarlier.find((x) => x.kind === 'create' && x.identifier === w.identifier);
        // (a url not in Linear's shape is stored as none, and listed so)
        if (e == null || e.url !== cut) out.push(`${w.identifier} is not listed as an earlier write with its stored, cut url`);
      }
      // (the walk opens one of the earlier writes' links)
      if (!ctx.answer.writtenEarlier.some((e) => typeof e.url === 'string' && e.url !== '')) out.push('no earlier write has a link to open');
      const failed = ctx.answer.failed;
      // (each issue run 1 created: drafted, as not named before Linear indexed it, or as a comment past the first, or the
      // first comment's storeYoung line)
      for (const w of ctx.first.written.filter((x) => x.kind === 'create')) {
        const told = ctx.answer.drafted.some((d) => d.shortId === w.shortId) || failed.some((f) => f.shortId === w.shortId && is(f, YOUNG));
        if (!told) out.push(`${w.shortId} is neither drafted nor in the storeYoung line`);
      }
      for (const f of failed) if (!is(f, YOUNG) && f.kind !== 'create') out.push(`the run again has another failed line: ${nameOf(f)}`);
      return out;
    },
  },
};

module.exports = {WALK, raisedSecrets};
