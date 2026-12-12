'use strict';
// The driver's refusals. Each returns null when the block or run may go on, or one line saying why not.

const MIN = 60000;
const WINDOW_MS = (24 * 60 + 10) * MIN; // the read-back's 24 h 10 min
const TEAM_CREATES = 20; // a team's creates in the window
const READ_CAP = 10; // Sentry issues one run reads
const WORKSPACE_STOP = 200; // issues in the test workspace
const QUIET_MS = 10 * MIN; // the other team untouched before E11

function blockStart({lastCreateAt, now}) {
  if (lastCreateAt == null) return null;
  const from = lastCreateAt + WINDOW_MS;
  return now >= from ? null : `the block starts 24 h 10 min after the last create, at ${new Date(from).toISOString()}`;
}

function creates({inWindow, planned}) {
  const total = inWindow + planned;
  return total <= TEAM_CREATES ? null : `the window would hold ${total} creates; the team's limit is ${TEAM_CREATES}`;
}

function expected({inWindow, expected: want}) {
  return inWindow === want ? null : `the window holds ${inWindow} creates; the plan expects ${want}`;
}

function readCap({unresolved}) {
  return unresolved <= READ_CAP ? null : `the run's scope lists ${unresolved} unresolved issues; a run reads at most ${READ_CAP}`;
}

function workspace({issues}) {
  return issues <= WORKSPACE_STOP ? null : `the test workspace holds ${issues} issues; the driver stops above ${WORKSPACE_STOP}`;
}

function otherTeamQuiet({updatedAt, now}) {
  const recent = updatedAt.some((t) => {
    const ms = Date.parse(t);
    return !Number.isFinite(ms) || now - ms <= QUIET_MS;
  });
  return recent ? 'an issue of the other team was updated in the last 10 minutes; E11 waits' : null;
}

// the home's store: comments are drafts until it is 24 h old (the warm-up row starts its clock)
const STORE_AGE_MS = 24 * 60 * MIN;
function storeOld({age}) {
  if (age == null) return 'the home\'s store has no first time yet: run the warm-up row first';
  return age >= STORE_AGE_MS ? null : 'the home\'s store is under 24 h old, so every comment would be a draft';
}

const SETS = [1, 2, 3, 4];
function linkSet({record, set}) {
  if (!SETS.includes(set)) return `link set ${set} is not one of ${SETS.join(', ')}`;
  const used = record.sets != null ? record.sets[set] : undefined;
  return used == null ? null : `link set ${set} was used by run ${used.run}`;
}

// the walk's first run decides no comment: no issue of its project's window has an open Linear issue holding its link,
// and none whose match can't be decided
function walkClear({open, undecided}) {
  const of = (n) => `${n} issue${n === 1 ? '' : 's'} of the walk's project in the window`;
  if (open > 0) return `${of(open)} ${open === 1 ? 'has' : 'have'} an open Linear issue holding ${open === 1 ? 'its' : 'their'} link: close or archive ${open === 1 ? 'it' : 'them'} in the team first`;
  if (undecided > 0) return `Linear's match for ${of(undecided)} couldn't be decided: run the walk again later`;
  return null;
}

module.exports = {walkClear, blockStart, creates, expected, readCap, workspace, otherTeamQuiet, storeOld, linkSet, WINDOW_MS, TEAM_CREATES, READ_CAP};
