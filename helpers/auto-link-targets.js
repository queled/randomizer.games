/**
 * Which tournaments the recurring auto-link handles: the active ones, and those just
 * imported whatever their state (a finished tournament never becomes active, its races
 * would stay unlinked). An event its organizer never closed stays "active" for years: once
 * over, it is only handled in the day after its weekly refresh (sync-tournaments.js).
 */

const { isOver } = require('./tournament-refresh');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const CREATED_LOOKBACK_DAYS = 90;
// Several passes: the accounts learned from the first links recognise more players
const IMPORTED_LOOKBACK_MS = DAY_MS;

const ACTIVE_TOURNAMENT_STATES = [
  'pending',
  'underway',
  'in_progress',
  'active',
  '1',
  '2',
  'ACTIVE',
  'CREATED'
];

// Stricter for a finished tournament: nobody watches its links
const FINISHED_THRESHOLD = 320;
const FINISHED_MIN_GAP = 80;

function autoLinkTargetsQuery(now = Date.now()) {
  const importedSince = new Date(now - IMPORTED_LOOKBACK_MS);
  return {
    $or: [
      { state: { $in: ACTIVE_TOURNAMENT_STATES } },
      // start.gg event not started yet (stored lowercase), still near its start date
      { state: 'created', startDate: { $gte: new Date(now - CREATED_LOOKBACK_DAYS * DAY_MS) } },
      { createdAt: { $gte: importedSince } },
      { 'source.importedAt': { $gte: importedSince } }
    ]
  };
}

// Among the tournaments of autoLinkTargetsQuery()
function isAutoLinkDue(tournament, { playedLately = false, now = Date.now() } = {}) {
  if (!isOver(tournament, playedLately, now)) return true;
  return [tournament.createdAt, tournament.source?.importedAt]
    .some((date) => date && now - new Date(date).getTime() <= IMPORTED_LOOKBACK_MS);
}

function isFinishedTournament(tournament) {
  const state = String(tournament?.state || '');
  return state !== 'created' && !ACTIVE_TOURNAMENT_STATES.includes(state);
}

// Scores asked of a tournament's links
function autoLinkLimits(tournament, { threshold, minGap }) {
  return isFinishedTournament(tournament)
    ? { threshold: Math.max(threshold, FINISHED_THRESHOLD), minGap: Math.max(minGap, FINISHED_MIN_GAP) }
    : { threshold, minGap };
}

// The result of a finished tournament is final: a room won by the other player is doubtful
function keepSureProposals(tournament, proposals) {
  return isFinishedTournament(tournament) ? proposals.filter((proposal) => !proposal.otherWinner) : proposals;
}

module.exports = { autoLinkTargetsQuery, isAutoLinkDue, isFinishedTournament, autoLinkLimits, keepSureProposals };
