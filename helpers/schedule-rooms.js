/**
 * Links between the racetime.gg rooms Mido's House (or Hyrule Town Hall) gives and the
 * start.gg sets they were opened for, made by sync-schedule-sites.js.
 *
 * A link made from the site follows the site. When a race is played again in another room
 * (the first one cancelled, or its result set aside), the site only keeps the new room: the
 * old one leaves the match, which would otherwise look full and refuse the new one. Two
 * rooms stay though the site has something else:
 *   - a cancelled one with no other room listed: it tells that nobody finished
 *     (double-forfeits.js);
 *   - a finished one the score still needs: the site sometimes drops a race that was played.
 */

const { getExpectedStartggRaceCount, getRaceGameNumber } = require('../services/tournament-autolink');

// A link made by hand is never touched; one made from the site scores just below
const MANUAL_LINK_CONFIDENCE = 999;
const SCHEDULE_LINK_CONFIDENCE = 900;
const STARTGG_COMPLETED = 3;

const roomPath = url => String(url || '').replace(/^https:\/\/racetime\.gg/, '');
const roomsOf = match => (match.raceUrls?.length ? match.raceUrls : [match.raceUrl]).filter(Boolean);

/**
 * @param {Object} params
 * @param {Array} params.races - races the site lists: { startggSetId, roomUrl }
 * @param {Array} params.stored - races in the base with one of these rooms, or linked from the
 *   site to one of these sets: { url, info, status, tournamentId, startggSetId, matchId, matchConfidence }
 * @param {Array} params.matches - matches of the tournament: { startggSetId, state, displayScore, raceUrl, raceUrls }
 * @returns {{ pending: Array, moved: Array, replaced: Array }} the listed races to link to their
 *   set, the stored ones to take off another match first, and the ones whose room was replaced
 */
function planRoomLinks({ races, stored, matches, tournamentId }) {
  const matchBySet = new Map(matches.filter(m => m.startggSetId).map(m => [String(m.startggSetId), m]));
  const given = races.filter(r => r.roomUrl && matchBySet.has(String(r.startggSetId)));
  const byUrl = new Map(stored.map(race => [race.url, race]));
  const ofTournament = race => String(race.tournamentId) === String(tournamentId);

  const pending = [];
  const moved = [];
  // Listed rooms of each set, on their match or about to be
  const roomsBySet = new Map();
  for (const r of given) {
    const race = byUrl.get(roomPath(r.roomUrl));
    if (!race || race.matchId || (race.tournamentId && !ofTournament(race))) continue;
    const setId = String(r.startggSetId);
    if (String(race.startggSetId) !== setId) {
      if (race.startggSetId && Number(race.matchConfidence) >= MANUAL_LINK_CONFIDENCE) continue;
      if (race.startggSetId) moved.push(race);
      pending.push(r);
    }
    roomsBySet.set(setId, (roomsBySet.get(setId) || new Set()).add(race.url));
  }

  const listed = new Set(given.map(r => roomPath(r.roomUrl)));
  const unlisted = stored.filter(race => (
    Number(race.matchConfidence) === SCHEDULE_LINK_CONFIDENCE && ofTournament(race)
    && roomsBySet.has(String(race.startggSetId)) && !listed.has(race.url)
  ));
  const replaced = unlisted.filter(race => race.status === 'cancelled');
  const cancelled = new Set(replaced.map(race => race.url));

  // Finished rooms: only those beyond the games of the series, known once the set is over
  for (const [setId, rooms] of roomsBySet) {
    const match = matchBySet.get(setId);
    const finished = unlisted.filter(race => String(race.startggSetId) === setId && !cancelled.has(race.url));
    if (!finished.length || Number(match.state) !== STARTGG_COMPLETED) continue;
    const held = new Set([...roomsOf(match), ...rooms].filter(url => !cancelled.has(url)));
    // Some organizers only report the winner: the listed rooms and the "game 3" of a label count too
    const games = Math.max(getExpectedStartggRaceCount(match), rooms.size, ...finished.map(race => getRaceGameNumber(race) || 0));
    if (held.size - games >= finished.length) replaced.push(...finished);
  }

  return { pending, moved, replaced };
}

/**
 * Rooms attached to a tournament rebuilt from its races while they were open, and cancelled
 * since: they leave it, as a race with no match shows among the qualifiers.
 */
async function releaseCancelledRooms(tournamentId, Race) {
  await Race.updateMany(
    { tournamentId, status: 'cancelled' },
    { $unset: { tournamentId: 1, tournamentPhase: 1, tournamentPool: 1, matchPlayers: 1, tiebreak: 1 } }
  );
}

module.exports = { planRoomLinks, releaseCancelledRooms, roomPath, SCHEDULE_LINK_CONFIDENCE };
