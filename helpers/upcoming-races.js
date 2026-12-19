/**
 * Upcoming races of a tournament: Mido's House's (or Hyrule Town Hall's) schedule, with the
 * restreams SpeedGaming announces (`speedgamingSchedule`, scripts/sync-speedgaming.js) added
 * to the race they are for, or as races of their own when the site does not list them.
 */
const { normalizeName } = require('./restream-titles');

// Two listings of one race start within this
const SAME_RACE_MS = 3600 * 1000;
// A race left over by a run that no longer reads its event
const STALE_MS = 8 * 3600 * 1000;

const channelKey = url => String(url || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');

function samePlayers(a, b) {
  const x = (a || []).map(normalizeName).filter(Boolean).sort().join('|');
  return !!x && x === (b || []).map(normalizeName).filter(Boolean).sort().join('|');
}

function upcomingRaces(tournament, now = Date.now()) {
  const schedule = (tournament?.midosHouse?.schedule || []).map(r => ({ ...r, restreams: [...(r.restreams || [])] }));
  for (const race of tournament?.speedgamingSchedule || []) {
    const at = new Date(race.startAt).getTime();
    if (!(at > now - STALE_MS)) continue;
    const same = schedule.find(r => Math.abs(new Date(r.startAt).getTime() - at) < SAME_RACE_MS
      && ((race.startggSetId && r.startggSetId === race.startggSetId) || samePlayers(r.entrants, race.entrants)));
    if (!same) {
      schedule.push({ ...race, restreams: [...(race.restreams || [])] });
      continue;
    }
    const known = new Set(same.restreams.map(s => channelKey(s.url)));
    same.restreams.push(...(race.restreams || []).filter(s => !known.has(channelKey(s.url))));
    if (!same.roomUrl && race.roomUrl) same.roomUrl = race.roomUrl;
  }
  return schedule.sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
}

module.exports = { upcomingRaces };
