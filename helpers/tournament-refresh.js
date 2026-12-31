/**
 * When the 15-minute job (sync-tournaments.js) reads a tournament again on its platform.
 *
 * start.gg: at every run. Challonge allows 500 API requests per 30 days: once per
 * `challongeHours`. Some organizers never close their event, which start.gg and Challonge keep
 * "active" for years: once over for the site, it is read once a week, like a played bracket
 * awaiting the organizer's review.
 */

const { calculateTournamentStatus } = require('./tournament-status');

const HOUR_MS = 60 * 60 * 1000;
const QUIET_HOURS = 7 * 24;

/**
 * Over for the site, whatever its platform says, with no race lately
 * @param {boolean} playedLately - one of its races was played in the last week (playedLatelyIds)
 */
function isOver(tournament, playedLately, now = Date.now()) {
  return !playedLately && calculateTournamentStatus(tournament, now) === 'terminé';
}

function isRefreshDue(tournament, { challongeHours = 24, playedLately = false, now = Date.now() } = {}) {
  const fromStartgg = !!tournament.startggId;
  const last = fromStartgg ? tournament.source?.importedAt : tournament.challongeSyncedAt;
  if (!last) return true;
  const quiet = tournament.state === 'awaiting_review' || isOver(tournament, playedLately, now);
  const hours = Math.max(fromStartgg ? 0 : challongeHours, quiet ? QUIET_HOURS : 0);
  return now - new Date(last).getTime() >= hours * HOUR_MS;
}

/** Ids of the tournaments with a race played in the last week, as strings */
async function playedLatelyIds(tournaments, Race, now = Date.now()) {
  const ids = await Race.distinct('tournamentId', {
    tournamentId: { $in: tournaments.map(t => t._id) },
    startedAt: { $gte: new Date(now - QUIET_HOURS * HOUR_MS) }
  });
  return new Set(ids.map(String));
}

module.exports = { isOver, isRefreshDue, playedLatelyIds };
