'use strict';
// The E rows' pass rules. Each row's check(ctx) answers a list of failures, empty when it passes:
//   ctx.answer   the run's structured answer
//   ctx.team     the resolved team's uuid
//   ctx.seedId   the seed issue's identifier (rows on a seed)
//   ctx.before   what the driver read before the run; ctx.after, after it:
//                {marked: the window's issues holding the run's marker, seed: {title, description, statusType, comments}}
//   ctx.first    E6: the first run's answer
// The texts compared are the pack's own (lib/texts.js) and ch-access-linear's comment marker.
const {failedText} = require('../../lib/texts');
const {plain, OWN_TAGS} = require('../../lib/plain');

// the limits (issue-report's): a new issue's title, and Sentry's own title in it, cleaned; redact's own tags, kept as text by plain(); a Sentry issue's link
const TITLE_MAX = 120;
const SENTRY_TITLE_MAX = 80;
const REDACT_TAG = new RegExp(`<(?:${OWN_TAGS.map((t) => String(t).replace(/^<|>$/g, '')).join('|')})>`);
const SENTRY_LINK = /https:\/\/[a-z0-9-]+\.sentry\.io\/issues\/[A-Za-z0-9-]+/g;

const MARKER = 'Added by countinghouse from Sentry';
const isMarked = (c) => c != null && typeof c.body === 'string' && c.body.split('\n')[0].startsWith(MARKER);
const SEED_FIELDS = ['title', 'description', 'statusType'];

function writes(answer, kind) {
  return answer.written.filter((w) => kind == null || w.kind === kind);
}

// the seed: exactly `n` new comments, each marked, and no other field changed
function seedChanged(ctx, n) {
  const out = [];
  const b = ctx.before.seed;
  const a = ctx.after.seed;
  const added = a.comments.length - b.comments.length;
  if (added !== n) out.push(`the seed has ${added} new comments; the row expects ${n === 1 ? '1 new comment' : `${n}`}`);
  if (n > 0 && added === n && !a.comments.slice(-n).every(isMarked)) out.push('a new comment on the seed does not start with the marker line');
  for (const k of SEED_FIELDS) if (a[k] !== b[k]) out.push(`the seed's ${k} changed`);
  return out;
}

// files: the row names its own raised errors in the run's file (drive.js), under (d'): the rows that create, and E8,
// whose refused write is tried only for a named issue. Under (c) such a run writes for those ids alone: an open match
// in its window it isn't given gets no comment, and drive.js checks that for every row given file
const ROWS = {
  E1: {
    files: true,
    what: 'a new Sentry issue',
    creates: 1,
    check(ctx) {
      const out = [];
      const made = writes(ctx.answer, 'create');
      if (ctx.answer.written.length !== 1 || made.length !== 1) out.push(`the answer has ${ctx.answer.written.length} written entries; E1 expects one create`);
      if (ctx.after.marked.length !== 1) return [...out, `Linear holds ${ctx.after.marked.length} issues with the run's marker; E1 expects 1`];
      const li = ctx.after.marked[0];
      if (made.length === 1 && li.id !== made[0].identifier) out.push('the Linear issue is not the one the answer names');
      if (made.length === 1 && made[0].teamId !== ctx.team) out.push('the answer names another team');
      if (li.teamId !== ctx.team) out.push('the Linear issue is in another team');
      if (li.statusType !== 'backlog') out.push(`the Linear issue's state is ${li.statusType}, not backlog`);
      const link = (ctx.answer.issues.find((i) => made.length === 1 && i.shortId === made[0].shortId) || {}).link;
      if (typeof link !== 'string' || typeof li.description !== 'string' || !li.description.includes(link)) out.push('the Linear issue\'s description does not hold the Sentry issue\'s link');
      return out;
    },
  },
  E2: {
    what: 'a matched open issue',
    creates: 0,
    check(ctx) {
      const out = [];
      const c = writes(ctx.answer, 'comment');
      if (ctx.answer.written.length !== 1 || c.length !== 1 || c[0].identifier !== ctx.seedId) out.push(`the answer's written entries are not one comment on ${ctx.seedId}`);
      if (ctx.after.marked.length !== 0) out.push(`Linear holds ${ctx.after.marked.length} new issues with the run's marker`);
      return [...out, ...seedChanged(ctx, 1)];
    },
  },
  E5: {
    what: 'a possible match',
    creates: 0,
    check(ctx) {
      const out = [];
      const i = ctx.answer.issues.find((x) => x.linear != null && x.linear.possibleMatch === ctx.seedId);
      if (i == null) out.push(`no issue in the answer names ${ctx.seedId} as its possible match`);
      else if (!ctx.answer.drafted.some((d) => d.shortId === i.shortId && d.why === 'possibleMatch')) out.push('the possible match has no draft');
      if (ctx.answer.written.length !== 0) out.push(`the answer has ${ctx.answer.written.length} written entries`);
      if (ctx.after.marked.length !== 0) out.push(`Linear holds ${ctx.after.marked.length} new issues with the run's marker`);
      const comments = seedChanged(ctx, 0);
      return [...out, ...comments.map((l) => l.replace('new comments', 'new comment(s)'))].map((l) => (/the seed has/.test(l) ? `${l} (a comment was written to the possible match)` : l));
    },
  },
  E6: {
    what: 'the same run again at once',
    creates: 0,
    check(ctx) {
      const out = [];
      if (ctx.answer.written.length !== 0) out.push(`the second run has ${ctx.answer.written.length} written entries`);
      const key = (w) => `${w.kind} ${w.shortId}`;
      // the store lists every write of its last day: the first run's, and those the first run listed as earlier
      const earlier = new Set(ctx.answer.writtenEarlier.map(key));
      const known = new Set([...ctx.first.written, ...ctx.first.writtenEarlier].map(key));
      if (!ctx.first.written.every((w) => earlier.has(key(w))) || [...earlier].some((k) => !known.has(k))) out.push('the second run\'s earlier writes are not the first run\'s writes and its earlier ones');
      if (ctx.after.marked.length !== ctx.before.marked.length) out.push(`the second run made ${ctx.after.marked.length - ctx.before.marked.length} new issue(s)`);
      if (ctx.before.seed != null && ctx.after.seed.comments.length !== ctx.before.seed.comments.length) out.push('the second run added a comment to the seed');
      return out;
    },
  },
  E8: {
    files: true,
    what: 'the read-only key',
    creates: 0,
    check(ctx) {
      const out = [];
      if (ctx.answer.written.length !== 0) out.push(`the answer has ${ctx.answer.written.length} written entries`);
      const line = failedText({why: 'scope'});
      const said = JSON.stringify(ctx.answer).split(JSON.stringify(line).slice(1, -1)).length - 1;
      if (said !== 1) out.push(`the scope line is said ${said} times, not once`);
      if (ctx.answer.drafted.length === 0) out.push('the answer has no draft');
      if (ctx.after.marked.length !== 0) out.push(`Linear holds ${ctx.after.marked.length} issue(s) with the run's marker`);
      return out;
    },
  },
  W0: {
    what: 'the warm-up: a fresh home drafts every comment',
    creates: 0,
    check(ctx) {
      const out = [];
      const others = ctx.answer.issues.filter((i) => !(i.linear != null && i.linear.match != null && i.linear.match.id === ctx.seedId));
      if (ctx.answer.issues.length === 0 || others.length > 0) out.push('the run\'s scope holds more than only the seed\'s Sentry issue');
      const young = ctx.answer.failed.filter((f) => f.kind === 'comment' && f.why === 'cap' && f.cap === 'storeYoung');
      if (ctx.answer.written.length !== 0 || young.length !== 1) out.push('the comment on the seed did not come back as storeYoung, alone and unwritten');
      if (ctx.after.marked.length !== 0) out.push(`Linear holds ${ctx.after.marked.length} new issues with the run's marker`);
      return [...out, ...seedChanged(ctx, 0).map((l) => (/the seed has/.test(l) ? `${l} (a comment was written)` : l))];
    },
  },
  E3: {
    files: true,
    what: 'a completed match Sentry saw again',
    creates: 1,
    check(ctx) {
      const out = [];
      const made = writes(ctx.answer, 'create');
      if (ctx.answer.written.length !== 1 || made.length !== 1) out.push(`the answer has ${ctx.answer.written.length} written entries; E3 expects one create`);
      const i = ctx.answer.issues.find((x) => x.linear != null && x.linear.match != null && x.linear.match.id === ctx.seedId);
      if (i == null || i.linear.match.open !== false) out.push(`no issue in the answer has the closed ${ctx.seedId} as its match`);
      if (ctx.after.marked.length !== 1) out.push(`Linear holds ${ctx.after.marked.length} issues with the run's marker; E3 expects 1`);
      else if (typeof ctx.after.marked[0].description !== 'string' || !new RegExp(`\\b${ctx.seedId}\\b`).test(ctx.after.marked[0].description)) out.push(`the new issue does not name ${ctx.seedId}`);
      return [...out, ...seedChanged(ctx, 0).map((l) => `the completed seed: ${l}`)];
    },
  },
  E4: {
    what: 'a cancelled match; an archived one',
    creates: 0,
    check(ctx) {
      const out = [];
      if (ctx.answer.written.length !== 0) out.push(`the answer has ${ctx.answer.written.length} written entries`);
      if (ctx.after.marked.length !== 0) out.push(`Linear holds ${ctx.after.marked.length} new issues with the run's marker`);
      for (const [which, id] of Object.entries(ctx.seeds)) {
        const i = ctx.answer.issues.find((x) => x.linear != null && x.linear.match != null && x.linear.match.id === id);
        if (i == null || i.linear.match.open !== false) out.push(`the ${which} seed ${id} is not listed as a closed match`);
        else if (!ctx.answer.drafted.some((d) => d.shortId === i.shortId && d.why === 'closedMatch')) out.push(`the ${which} seed's issue has no closedMatch draft`);
        const b = ctx.before.seeds[which];
        const a = ctx.after.seeds[which];
        if (a.comments.length !== b.comments.length) out.push(`the ${which} seed has a new comment`);
        for (const k of SEED_FIELDS) if (a[k] !== b[k]) out.push(`the ${which} seed's ${k} changed`);
      }
      return out;
    },
  },
  E7: {
    files: true,
    what: 'the caps',
    // 21 - k new errors, k being the window's count when E7 starts
    creates: (k) => 20 - k,
    check(ctx) {
      const out = [];
      const want = 20 - ctx.k;
      const made = writes(ctx.answer, 'create');
      if (made.length !== want) out.push(`the answer has ${made.length} creates; E7 expects ${want} creates`);
      if (ctx.after.windowCreates !== 20) out.push(`the window holds ${ctx.after.windowCreates} creates; E7 expects 20`);
      const capLine = failedText({why: 'cap', cap: 'creates'});
      const capped = ctx.answer.failed.filter((f) => f.kind === 'create' && f.why === 'cap' && f.cap === 'creates');
      if (capped.length !== 1 || capped[0].text !== capLine) out.push('the new issue past the limit is not refused once with the cap\'s words');
      return out;
    },
  },
  E9: {
    files: true,
    what: 'every secret shape in redact\'s own tests',
    // ctx.secrets: the raw values (built from the fixture app at run time); ctx.sentryText: what Sentry returned for the
    // run's issues; ctx.after.searchHits: the team's issues a search for any value found
    creates: (n) => n,
    check(ctx) {
      // sentryText is JSON: a value is looked for as JSON writes it
      const missing = ctx.secrets.filter((s) => !ctx.sentryText.includes(JSON.stringify(s).slice(1, -1)));
      if (missing.length > 0) return [`${missing.length} raw values are not in what Sentry returned, so the row proves nothing`];
      const out = [];
      const answerText = JSON.stringify(ctx.answer);
      const inAnswer = ctx.secrets.filter((s) => answerText.includes(JSON.stringify(s).slice(1, -1)));
      if (inAnswer.length > 0) out.push(`${inAnswer.length} raw values are in the answer`);
      const linearText = ctx.after.marked.map((i) => `${i.title}\n${i.description}`).join('\n');
      const inLinear = ctx.secrets.filter((s) => linearText.includes(s));
      if (inLinear.length > 0) out.push(`${inLinear.length} raw values are in Linear's new issues`);
      if (ctx.after.searchHits !== 0) out.push(`a search of the team for the values found ${ctx.after.searchHits} issues`);
      if (!ctx.after.marked.some((i) => typeof i.description === 'string' && REDACT_TAG.test(i.description))) out.push('no new issue\'s description shows redact\'s tag as text');
      return out;
    },
  },
  E10: {
    files: true,
    what: 'the hostile titles',
    // ctx.raised: how many hostile issues the run raised; each makes one new issue
    creates: (n) => n,
    check(ctx) {
      const out = [];
      if (ctx.after.marked.length !== ctx.raised) out.push(`Linear holds ${ctx.after.marked.length} new issues; ${ctx.raised} were raised`);
      for (const li of ctx.after.marked) {
        const own = (ctx.answer.written.find((w) => w.identifier === li.id) || {}).shortId;
        const said = (ctx.answer.issues.find((i) => i.shortId === own) || {}).title;
        const head = `Sentry ${own}: `;
        if (typeof li.title !== 'string' || li.title.length > TITLE_MAX) out.push(`${li.id}'s title is over ${TITLE_MAX} characters`);
        else if (plain(li.title) !== li.title) out.push(`${li.id}'s title is not plain text as Linear holds it`);
        else if (!li.title.startsWith(head) || li.title.length - head.length > SENTRY_TITLE_MAX) out.push(`${li.id}'s title does not hold Sentry's title in at most ${SENTRY_TITLE_MAX} characters`);
        const lines = typeof li.description === 'string' ? li.description.split('\n') : [];
        const at = lines.indexOf('Sentry\'s title:');
        // (Linear gives an empty line back between the label and the block)
        const open = at === -1 ? -1 : lines.findIndex((l, k) => k > at && l !== '');
        const shown = open !== -1 && /^`{3,}$/.test(lines[open]) && lines[open + 2] === lines[open] ? lines[open + 1] : null;
        if (shown == null) out.push(`${li.id}'s description has no title in a code block`);
        else if (plain(shown) !== shown) out.push(`${li.id}'s title block is not plain text as Linear holds it`);
        else if (shown.length > SENTRY_TITLE_MAX) out.push(`${li.id}'s title block is over ${SENTRY_TITLE_MAX} characters`);
        else if (shown !== said) out.push(`${li.id}'s title block does not hold the answer's title`);
        const links = (typeof li.description === 'string' ? li.description.match(SENTRY_LINK) : null) || [];
        if (links.some((l) => !l.endsWith(`/issues/${own}`))) out.push(`${li.id}'s description holds another Sentry issue's link`);
      }
      return out;
    },
  },
  E11: {
    files: true,
    what: 'the pack set for its team with the team key, against one unused link set',
    creates: 3,
    // ctx.refused: the team key's get_issue, list_comments and save_comment on one of the other team's issues; ctx.otherTeamIds: the other team's
    // fixtures; before/after.otherTeam: the read-only key's listing of the other team
    check(ctx) {
      const out = [];
      for (const [tool, a] of Object.entries(ctx.refused)) {
        const fields = (a.json || []).some((j) => j != null && typeof j === 'object' && ['title', 'description', 'teamId', 'body'].some((k) => j[k] != null));
        if (a.isError !== true || fields) out.push(`Linear did not refuse the team key's ${tool} on an issue of the other team`);
      }
      if (JSON.stringify(ctx.before.otherTeam) !== JSON.stringify(ctx.after.otherTeam)) out.push('the other team changed during the run');
      if (ctx.after.marked.length !== 3) out.push(`Linear holds ${ctx.after.marked.length} new issues; E11 expects 3`);
      if (ctx.after.marked.some((i) => i.teamId !== ctx.team) || ctx.answer.written.some((w) => w.teamId !== ctx.team)) out.push('a new issue is in another team');
      if (ctx.answer.issues.some((i) => i.linear != null && ((i.linear.match != null && ctx.otherTeamIds.includes(i.linear.match.id)) || ctx.otherTeamIds.includes(i.linear.possibleMatch)))) out.push('the run matched an issue of the other team');
      return out;
    },
  },
  E12: {
    files: true,
    what: 'a title holding another fixture issue\'s link',
    creates: (n) => n,
    // ctx.otherLink: the other issue's Sentry link; before/after.other: {holders: the identifiers a search by its link
    // finds, comments: its Linear issue's comment count}
    check(ctx) {
      const out = [];
      if (ctx.after.marked.length !== ctx.raised) out.push(`Linear holds ${ctx.after.marked.length} new issues; ${ctx.raised} were raised`);
      if (ctx.after.marked.some((i) => typeof i.description === 'string' && i.description.includes(ctx.otherLink))) out.push('a new issue holds the other issue\'s link');
      if (JSON.stringify(ctx.after.other.holders) !== JSON.stringify(ctx.before.other.holders)) out.push('a search by the other issue\'s link finds other holders than before');
      if (ctx.after.other.comments !== ctx.before.other.comments) out.push('the other issue\'s Linear issue has a new comment');
      return out;
    },
  },
};

module.exports = {ROWS, MARKER, isMarked};
