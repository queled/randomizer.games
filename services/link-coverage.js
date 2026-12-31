const { QUALIFIER_PHASE } = require('./tournament-autolink');

/**
 * How many played matches of each tournament have their races linked, for the admin
 * list of tournaments. A played match is a completed match between two named players,
 * forfeits (start.gg "DQ", or a set gone through alone after a double forfeit) left out:
 * they never have a race.
 *
 * status: complete (every played match linked), partial, none (no race at all: a game
 * not raced on racetime.gg), empty (no played match yet).
 *
 * rebuilt: a tournament with no bracket online (a league season, an event run on Discord),
 * whose matches were made from its races. They list them by URL, and nothing is left to
 * link by hand: a match without a race was played without a room.
 */

const STARTGG_COMPLETED = 3;
const DQ_SCORE = /\bDQ\b/i;

function isNamed(name) {
  return !!name && name !== 'TBD';
}

function coverageStatus({ playedMatches, linkedMatches, races }) {
  if (!playedMatches) return 'empty';
  if (linkedMatches === playedMatches) return 'complete';
  if (!linkedMatches && !races) return 'none';
  return 'partial';
}

/**
 * @param {Object} params
 * @param {Array} params.tournaments - lean tournaments with _id, startggId and, but for
 *   Challonge, matches (state, displayScore, raceUrl, raceUrls, startggSetId, player names)
 * @returns {Map<string, Object>} tournament id -> coverage
 */
async function computeLinkCoverage({ tournaments, Match, Race }) {
  const ids = tournaments.map((t) => t._id);
  const [races, challongeMatches] = await Promise.all([
    Race.find({ tournamentId: { $in: ids } })
      .select('url status tournamentId startggSetId matchId tiebreak tournamentPhase')
      .lean(),
    Match.find({ tournamentId: { $in: ids }, state: 'complete' })
      .select('tournamentId raceUrl player1Name player2Name')
      .lean()
  ]);

  const racesByTournament = new Map();
  for (const race of races) {
    const key = String(race.tournamentId);
    if (!racesByTournament.has(key)) racesByTournament.set(key, []);
    racesByTournament.get(key).push(race);
  }
  const challongeByTournament = new Map();
  for (const match of challongeMatches) {
    const key = String(match.tournamentId);
    if (!challongeByTournament.has(key)) challongeByTournament.set(key, []);
    challongeByTournament.get(key).push(match);
  }

  const coverage = new Map();
  for (const tournament of tournaments) {
    const key = String(tournament._id);
    const tournamentRaces = racesByTournament.get(key) || [];
    const linkedSets = new Set(tournamentRaces.map((r) => r.startggSetId).filter(Boolean));
    const linkedMatchIds = new Set(tournamentRaces.map((r) => r.matchId && String(r.matchId)).filter(Boolean));

    const ownMatches = tournament.matches || [];
    const rebuilt = !tournament.startggId && ownMatches.length > 0;
    const listedUrls = new Set(ownMatches.flatMap((match) => [match.raceUrl, ...(match.raceUrls || [])]));

    let playedMatches = 0;
    let linkedMatches = 0;
    if (tournament.startggId || rebuilt) {
      for (const match of ownMatches) {
        if (Number(match.state) !== STARTGG_COMPLETED || DQ_SCORE.test(match.displayScore || '') || match.withdrawnEntrantId) continue;
        if (!isNamed(match.player1?.name) || !isNamed(match.player2?.name)) continue;
        playedMatches++;
        if (match.raceUrl || match.raceUrls?.length || linkedSets.has(match.startggSetId)) linkedMatches++;
      }
    } else {
      for (const match of challongeByTournament.get(key) || []) {
        if (!isNamed(match.player1Name) || !isNamed(match.player2Name)) continue;
        playedMatches++;
        if (match.raceUrl || linkedMatchIds.has(String(match._id))) linkedMatches++;
      }
    }

    const counts = {
      playedMatches,
      linkedMatches,
      races: tournamentRaces.length,
      qualifierRaces: tournamentRaces.filter((r) => !r.startggSetId && !r.matchId && r.tournamentPhase === QUALIFIER_PHASE).length,
      tiebreakRaces: tournamentRaces.filter((r) => r.tiebreak).length,
      // Attached to the tournament but to no match, qualifier or tie-break: to check by hand
      orphanRaces: tournamentRaces.filter((r) => !r.startggSetId && !r.matchId && !r.tiebreak &&
        r.tournamentPhase !== QUALIFIER_PHASE && r.status !== 'cancelled' && !listedUrls.has(r.url)).length,
      rebuilt
    };
    coverage.set(key, {
      ...counts,
      missingMatches: playedMatches - linkedMatches,
      percent: playedMatches ? Math.floor((100 * linkedMatches) / playedMatches) : null,
      status: coverageStatus(counts)
    });
  }
  return coverage;
}

// Totals over the tournaments raced on racetime.gg ("none" ones left out)
function summarizeCoverage(coverage) {
  const summary = { playedMatches: 0, linkedMatches: 0, orphanRaces: 0, partial: 0, complete: 0, none: 0 };
  for (const entry of coverage.values()) {
    if (entry.status in summary) summary[entry.status]++;
    summary.orphanRaces += entry.orphanRaces;
    if (entry.status === 'none') continue;
    summary.playedMatches += entry.playedMatches;
    summary.linkedMatches += entry.linkedMatches;
  }
  summary.percent = summary.playedMatches
    ? Math.floor((1000 * summary.linkedMatches) / summary.playedMatches) / 10
    : null;
  return summary;
}

module.exports = { computeLinkCoverage, summarizeCoverage };
