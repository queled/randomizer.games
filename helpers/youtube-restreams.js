/**
 * Which tournament races a YouTube video is the restream of: shared by the search for
 * restreams (scripts/sync-race-restreams.js) and the discovery of the channels that
 * restream (scripts/discover-youtube-restreamers.js).
 */

const youtube = require('../services/youtube');
const { normalizeName, titleFitsEvent, titleNamesRace, countNamedPlayers } = require('./restream-titles');

const SAME_RACE_MS = 3600 * 1000;
// An upload comes within weeks of the race
const UPLOAD_MAX_DELAY_MS = 30 * 24 * 3600 * 1000;
// A broadcast lasts a few hours at most
const BROADCAST_MAX_MS = 12 * 3600 * 1000;
const TIEBREAK_RE = /\btie[\s-]?break/i;
// "Game 2", "Match 02", "Jogo 2", "[2]"
const GAME_RE = /(?:\b(?:game|match|jogo|g)\s*0?|\[)(\d)(?:\]|\b)/i;
// "(03/27/2025)": the day of the race
const TITLE_DATE_RE = /\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/;
const DAY_MS = 24 * 3600 * 1000;
const PART_RE = /\bpart\s*(\d+)\b/i;
// A restream of one race lasts this much longer than it (introduction, interviews)
const RACE_MARGIN_S = [5 * 60, 25 * 60];

function seconds(isoDuration) {
  const m = String(isoDuration || '').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : null;
}

const videoLength = video => seconds(video.contentDetails && video.contentDetails.duration);
const raceLength = race => (race && race.startedAt && race.endedAt ? (new Date(race.endedAt) - new Date(race.startedAt)) / 1000 : null);

/**
 * What the lengths (seconds) tell of a video and a race: 'fits', 'short' (the video cannot
 * hold the race; not told of a first part) or null (unknown, or a video of several games).
 */
function lengthFit(video, race, title) {
  if (!video || !race) return null;
  const margin = video - race;
  if (margin < 0) return PART_RE.test(title) ? null : 'short';
  return margin >= RACE_MARGIN_S[0] && margin <= RACE_MARGIN_S[1] ? 'fits' : null;
}

// Race url → its game number in a series of its tournament (null for a single race)
const gamesByTournament = new WeakMap();
function gameOf(race) {
  const tournament = race.tournament;
  if (!tournament || !tournament.matches) return null;
  if (!gamesByTournament.has(tournament)) {
    const games = new Map();
    for (const m of tournament.matches) {
      const urls = (m.raceUrls && m.raceUrls.length ? m.raceUrls : [m.raceUrl]).filter(Boolean);
      if (urls.length > 1) urls.forEach((url, i) => games.set(url.replace(/^https?:\/\/racetime\.gg/i, '').toLowerCase(), i + 1));
    }
    gamesByTournament.set(tournament, games);
  }
  return gamesByTournament.get(tournament).get(String(race.url).toLowerCase()) || null;
}

// The day a title gives (month first), as a UTC midnight time; null without one
function titleDay(title) {
  const m = String(title).match(TITLE_DATE_RE);
  if (!m || +m[1] > 12 || +m[2] > 31) return null;
  return Date.UTC(+m[3], +m[1] - 1, +m[2]);
}

// A channel named after one of its players ("<name>_tv", "123<name>"), names of 4 characters at least
function ownChannel(channelNames, race) {
  return (race.entrants || []).map(e => normalizeName(e.userName)).filter(n => n.length >= 4)
    .some(n => channelNames.some(c => c.includes(n) || (c.length >= 4 && n.includes(c))));
}

function fitsTournament(title, tournament) {
  const mh = (tournament && tournament.midosHouse) || {};
  return !mh.series || titleFitsEvent(title, mh.series, mh.event, mh.site);
}

/**
 * Tournament races sorted by start, to look up those around a video's date.
 * @param races finished races with `startedAt`, `entrants.userName` and `tournament`
 */
function raceIndex(races) {
  const sorted = races.filter(r => r.startedAt).map(r => ({ race: r, start: new Date(r.startedAt).getTime() })).sort((a, b) => a.start - b.start);
  const firstFrom = time => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].start < time) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  return {
    between(from, to) {
      const list = [];
      for (let i = firstFrom(from); i < sorted.length && sorted[i].start <= to; i++) list.push(sorted[i].race);
      return list;
    }
  };
}

// racetime.gg names only: the Twitch channels would take one call per race
const playersOf = race => (race.entrants || []).map(e => [e.userName].filter(Boolean));

/**
 * Races a video is the restream of, with the link to give:
 * - a broadcast archived on YouTube covering the race start, linked at that moment
 *   (every game of a series it covers);
 * - else an upload within weeks of the race, when it fits one race only; among races of
 *   the same players, the day in the title, a tie-break, or the game number of the
 *   series ("G2") picks one, else the only one its length fits; never a race longer than it.
 * The title names the race's players and no other event; a player's own channel is
 * not a restream.
 * @param channel { title, handle }
 * @returns [{ race, vodUrl }]
 */
function matchVideo(video, index, channel) {
  const title = video.snippet.title;
  const channelNames = [channel.title, channel.handle].map(normalizeName).filter(Boolean);
  const live = video.liveStreamingDetails && video.liveStreamingDetails.actualStartTime ? video.liveStreamingDetails : null;
  const named = race => titleNamesRace(title, playersOf(race)) && fitsTournament(title, race.tournament)
    && !ownChannel(channelNames, race);

  if (live) {
    const from = new Date(live.actualStartTime).getTime();
    const to = live.actualEndTime ? new Date(live.actualEndTime).getTime() : from + BROADCAST_MAX_MS;
    return index.between(from - BROADCAST_MAX_MS, to).filter(named)
      .map(race => ({ race, vodUrl: youtube.broadcastAt(video, race.startedAt) }))
      .filter(found => found.vodUrl);
  }
  const published = new Date(video.snippet.publishedAt).getTime();
  let matching = index.between(published - UPLOAD_MAX_DELAY_MS, published + SAME_RACE_MS).filter(named)
    .filter(race => lengthFit(videoLength(video), raceLength(race), title) !== 'short');
  const day = matching.length > 1 && titleDay(title);
  // The day in the title, in any time zone
  if (day) matching = matching.filter(race => Math.abs(new Date(race.startedAt).getTime() - day - DAY_MS / 2) <= DAY_MS);
  if (matching.length > 1) matching = matching.filter(race => !!race.tiebreak === TIEBREAK_RE.test(title));
  const game = matching.length > 1 && +((title.match(GAME_RE) || [])[1]);
  if (game) matching = matching.filter(race => gameOf(race) === game);
  if (matching.length > 1) matching = matching.filter(race => lengthFit(videoLength(video), raceLength(race), title) === 'fits');
  return matching.length === 1 ? [{ race: matching[0], vodUrl: `https://www.youtube.com/watch?v=${video.id}` }] : [];
}

// Uploads of a restreamer's schedule come weeks or months after the race, up to most of a year
const SCHEDULE_UPLOAD_MAX_DELAY_MS = 365 * 24 * 3600 * 1000;
// Games of the same players days apart at most: one series, when the bracket does not tell
const SERIES_MAX_GAP_MS = 7 * 24 * 3600 * 1000;
// "Finals 2", "Semifinal 1", "Playoffs 3": the game of a series in its round
const ROUND_GAME_RE = /\b(?:(?:semi|quarter)-?\s?finals?|finals?|playoffs?)\s*(?:match|game|g)?\s*(\d)\b/i;
// "Group A match 1", "Gruppe A Match 1": a game of the group stage
const GROUP_RE = /\b(?:group|gruppe|groupe|poule|grupo)\b/i;
// The same video uploaded again: its length within seconds
const REUPLOAD_MAX_GAP_S = 10;
const SEASON_RE = /\b(?:s|season|saison)\s?(\d{1,2})\b/i;
// Kinds of event a title names, the tournament's name has to name too: "Crosskeys Tournament
// 2021" is not the main tournament of 2021, "SGLIVE 2025" not the season's league
const SGL_RE = /\bsg ?l(?:ive)?\s?(?:20)?\d*\b|\bspeedgaming live\b/;
const EVENT_KINDS = [/\bcross ?keys\b/, /\bkeysanity\b/, /\bboots\b/, /\bco-?op\b/, /\bx?d ?hunt\b/, /\bmystery\b/, /\bspoiler\b/,
  /\bswordless\b/, /\bleague\b/, /\benemizer\b/, /\bno ?logic\b/, /\bmentor\b/, /\bmulti ?world\b/, /\bbingo\b/, /\brookie\b/, SGL_RE];
// Words of a tournament name that tell no tournament apart
const GENERIC_WORDS = new Set(['the', 'tournament', 'tournoi', 'community', 'season', 'saison', 'league', 'open', 'cup', 'winter', 'spring', 'summer', 'fall', 'autumn', 'main', 'edition']);

/**
 * How many words of the tournament's name (letters in them) a title names, a word also
 * as the start of a longer one ("alttp" in "alttpr"), plus its year and season; 0 without
 * one of its words, or for a title of another year or season. A name of generic words only
 * counts them when the title gives its year.
 */
function tournamentScore(title, name) {
  const words = String(title).toLowerCase().split(/[^a-z0-9]+/);
  const nameWords = String(name).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3 && /[a-z]/.test(w));
  const year = (String(name).match(/\b(20\d\d)\b/) || [])[1];
  if (words.some(w => /^20\d\d$/.test(w) && year && w !== year)) return 0;
  // A name of generic words only ("Main Tournament 2023"): those, with its year
  const distinct = nameWords.filter(w => !GENERIC_WORDS.has(w));
  const own = distinct.length || !year || !words.includes(year) ? distinct : nameWords;
  const season = (String(name).match(SEASON_RE) || [])[1];
  const titleSeason = (String(title).match(SEASON_RE) || [])[1];
  if (season && titleSeason && +season !== +titleSeason) return 0;
  const named = new Set(own.filter(w => words.some(t => t === w || (w.length >= 4 && t.startsWith(w))))).size;
  return named && named + (year && words.includes(year) ? 1 : 0) + (season && titleSeason ? 1 : 0);
}

// A title without the names of both sides ("I Like Big Boots" names no boots tournament)
function withoutNames(title, names) {
  return names.reduce((rest, name) => {
    const escaped = String(name).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return escaped ? rest.replace(new RegExp(escaped, 'gi'), ' ') : rest;
  }, String(title));
}

// A SpeedGaming Live event, by its name or, when its bracket keeps the plain title, by its
// description ("matcherino.com/t/sglive26")
function isSglEvent(tournament) {
  const description = String(tournament.description || '').replace(/<[^>]+>/g, ' ').toLowerCase();
  return SGL_RE.test(String(tournament.name || '').toLowerCase()) || SGL_RE.test(description);
}

// The title names a kind of event the tournament's name does not give; SpeedGaming Live
// names its events by game only ("SGL 2024" for its spoiler log tournament)
function otherEventKind(rest, tournament) {
  const lowerName = String(tournament.name || '').toLowerCase();
  const lowerRest = rest.toLowerCase();
  if (SGL_RE.test(lowerRest) && isSglEvent(tournament)) return false;
  return EVENT_KINDS.some(kind => kind.test(lowerRest) && !kind.test(lowerName));
}

const roomPath = url => String(url || '').replace(/^https?:\/\/(?:www\.)?racetime\.gg/i, '').toLowerCase();

/**
 * The races of a tournament a late upload may be of, with the names a title gives them
 * and their game in a series: Mido's House's schedule (its broadcasts in `language`); else
 * the bracket's matches (the names of both sides, teams too, a game a race); else its
 * races of two players, one series those of one Challonge match (`match`), or of one
 * `group` when its matches are a game each (weeks apart), else days apart at most.
 */
function scheduleEntries(tournament, language, races) {
  const gameOf = new Map();
  for (const m of tournament.matches || []) {
    const urls = (m.raceUrls && m.raceUrls.length ? m.raceUrls : [m.raceUrl]).filter(Boolean);
    urls.forEach((url, i) => gameOf.set(roomPath(url), urls.length > 1 ? i + 1 : null));
  }
  const past = ((tournament.midosHouse && tournament.midosHouse.pastRestreams) || [])
    .filter(e => e.roomUrl && (e.entrants || []).length === 2
      && (!language || (e.restreams || []).some(s => !s.language || s.language === language)))
    .map(e => ({ roomUrl: e.roomUrl, start: new Date(e.startAt).getTime(), names: e.entrants, game: gameOf.get(roomPath(e.roomUrl)) || null }));
  const byRoom = new Map((races || []).filter(r => r.startedAt).map(r => [roomPath(r.url), r]));
  past.forEach(e => { e.length = raceLength(byRoom.get(roomPath(e.roomUrl))); });
  if (past.length || !races) return past;

  const fromMatches = [];
  for (const m of tournament.matches || []) {
    const names = [m.player1, m.player2].map(p => p && p.name);
    if (!names[0] || !names[1]) continue;
    const urls = (m.raceUrls && m.raceUrls.length ? m.raceUrls : [m.raceUrl]).filter(Boolean);
    urls.forEach((url, i) => {
      const race = byRoom.get(roomPath(url));
      if (race) fromMatches.push({ roomUrl: race.url, start: new Date(race.startedAt).getTime(), names, game: urls.length > 1 ? i + 1 : null,
        length: raceLength(race), players: (race.entrants || []).map(e => [e.userName]) });
    });
  }
  if (fromMatches.length) return fromMatches;

  const pairKey = names => names.map(normalizeName).sort().join('|');
  const last = new Map();
  return [...byRoom.values()].filter(r => (r.entrants || []).length === 2)
    .map(r => ({ roomUrl: r.url, start: new Date(r.startedAt).getTime(), names: r.entrants.map(e => e.userName), length: raceLength(r), match: r.match || null, group: r.group || null }))
    .sort((a, b) => a.start - b.start)
    .map(e => {
      const previous = last.get(pairKey(e.names));
      const sameMatch = !!previous && !!e.match && e.match === previous.match;
      const sameSeries = previous && (e.match && previous.match
        ? sameMatch || (!!e.group && e.group === previous.group && previous.matchGame === 1)
        : e.start - previous.start <= SERIES_MAX_GAP_MS);
      e.game = sameSeries ? previous.game + 1 : 1;
      e.matchGame = sameMatch ? previous.matchGame + 1 : 1;
      last.set(pairKey(e.names), e);
      return e;
    });
}

/**
 * Restreams of a tournament archived later as one upload a game, titled with the names of
 * both sides (scheduleEntries): each pair's uploads go to its races in order, "Game N" or
 * "Finals N" to the Nth game of its last series before the upload. The lengths decide first:
 * never to a race longer than the video, to one it fits when there is one, and none when
 * a title without a number fits several.
 * @param tournament { name, description, matches, midosHouse.pastRestreams }
 * @param videos uploads of the restreamer's archive channel
 * @param language the channel's language, to keep to the schedule's broadcasts in it
 * @param races the tournament's races ({ url, startedAt, endedAt, entrants.userName, match, group }), when it has no schedule
 * @param taken rooms (racetime.gg paths) already linked to an upload of the channel
 * @returns [{ roomUrl, video, score }], `score` how much the title names the tournament
 */
function matchScheduleUploads(tournament, videos, language, { races, taken } = {}) {
  const pairKey = names => names.map(normalizeName).sort().join('|');
  const entries = scheduleEntries(tournament, language, races)
    .filter(e => !taken || !taken.has(roomPath(e.roomUrl)))
    .map(e => ({ ...e, key: pairKey(e.names) }))
    .sort((a, b) => a.start - b.start);
  const pairs = new Map(entries.map(e => [e.key, e.names.map(n => [n])]));

  const byPair = new Map();
  for (const video of videos) {
    const title = video.snippet.title;
    const part = title.match(PART_RE);
    const score = tournamentScore(title, tournament.name);
    if ((part && +part[1] > 1) || !score) continue;
    const key = [...pairs.keys()].find(k => titleNamesRace(title, pairs.get(k)));
    if (!key) continue;
    const rest = withoutNames(title, pairs.get(key).flat());
    if (otherEventKind(rest, tournament)) continue;
    const list = byPair.get(key) || [];
    list.push({ video, score, rest, published: new Date(video.snippet.publishedAt).getTime(),
      game: +((title.match(GAME_RE) || title.match(ROUND_GAME_RE) || [])[1]) || null,
      length: videoLength(video) });
    byPair.set(key, list);
  }

  const found = [];
  for (const [key, list] of byPair) {
    list.sort((a, b) => a.published - b.published || (a.game || 0) - (b.game || 0));
    const kept = list.filter((v, i) => !list.slice(0, i).some(o => v.length != null && o.length != null
      && Math.abs(v.length - o.length) <= REUPLOAD_MAX_GAP_S && v.game === o.game));
    const free = entries.filter(e => e.key === key);
    const fitsTime = (e, video) => e.start < video.published && video.published - e.start < SCHEDULE_UPLOAD_MAX_DELAY_MS;
    // Among the races it may be, those of a player the title names (a team's runner)
    const racesFor = v => {
      // A title naming a group is not of the playoffs
      const fitting = free.filter(e => (!v.game || e.game === v.game) && fitsTime(e, v) && !(e.match && !e.group && GROUP_RE.test(v.rest))
        && lengthFit(v.length, e.length, v.video.snippet.title) !== 'short');
      const named = fitting.filter(e => e.players && countNamedPlayers(v.rest, e.players));
      return named.length ? named : fitting;
    };
    const fitsLength = (v, e) => lengthFit(v.length, e.length, v.video.snippet.title) === 'fits';
    const link = (v, entry) => {
      found.push({ roomUrl: free.splice(free.indexOf(entry), 1)[0].roomUrl, video: v.video, score: v.score });
      left.splice(left.indexOf(v), 1);
    };
    const left = [...kept];
    // A numbered game: of the last series before the upload (the playoffs after the regular season)
    for (const v of kept.filter(o => o.game)) {
      const pool = racesFor(v).filter(e => fitsLength(v, e));
      if (pool.length) link(v, pool[pool.length - 1]);
    }
    // The others: those their length gives to one race, as long as there are some
    for (;;) {
      const sure = left.filter(v => !v.game).map(v => [v, racesFor(v).filter(e => fitsLength(v, e))]).find(([, pool]) => pool.length === 1);
      if (!sure) break;
      link(sure[0], sure[1][0]);
    }
    // Lengths that tell nothing (unknown, a video of several games)
    for (const v of left.filter(o => o.game)) {
      const pool = racesFor(v);
      if (pool.length) link(v, pool[pool.length - 1]);
    }
    for (const v of left.filter(o => !o.game)) {
      const pool = racesFor(v);
      if (pool.length && !pool.some(e => fitsLength(v, e))) link(v, pool[0]);
    }
  }
  return found;
}

module.exports = { fitsTournament, raceIndex, matchVideo, ownChannel, matchScheduleUploads };
