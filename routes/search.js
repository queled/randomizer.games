const express = require('express');
const router = express.Router();
const { Tournament } = require('../models');
const { gameLabel, tournamentGameLabel } = require('../helpers/game-label');
const { categoryLabel, multiworldRaceName } = require('../helpers/multiworld-races');
const { normalizePlayerName } = require('../helpers/player-aliases');
const { findPlayers } = require('../helpers/player-search');
const { searchRaces } = require('../services/race-search');
const { getGamesWithStatsCached } = require('./games');
const { getPlayersList } = require('./players');
const { getAllStreams } = require('./streams');

const SECTIONS = ['games', 'races', 'tournaments', 'players', 'streams'];

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The race categories a game's name stands for, so that part of it finds its races
const CATEGORIES_BY_NAME = [
  [/ocarina|\boot\b|\bootr\b/, ['oot', 'ootr']],
  [/majora|\bmm\b|mmr\b/, ['mm', 'mmr']],
  [/link.*past|\balttp\b|alttpr\b/, ['alttp', 'alttpr']],
  [/super.*metroid|\bsm\b|smr\b/, ['sm', 'smr']],
  [/super.*mario.*64|\bsm64\b/, ['sm64']],
  [/donkey.*kong.*64|\bdk64\b|\bdk64r\b/, ['dk64', 'dk64r']],
  [/wind.*waker|\btww\b/, ['tww']],
  [/twilight.*princess|\btp\b/, ['tp']],
  [/kingdom.*hearts.*(2|ii)|\bkh2\b/, ['kh2fm', 'kh2fmr', 'kh2r']],
  [/symphony.*night|\bsotn\b/, ['sotn']],
  [/smz3|super.*metroid.*link|link.*super.*metroid/, ['smz3']],
  [/ootmm|ocarina.*majora/, ['ootmm', 'oot', 'ootr', 'mm', 'mmr']]
];

function categoriesFromQuery(query) {
  const name = normalizePlayerName(query);
  return [...new Set(CATEGORIES_BY_NAME.flatMap(([pattern, categories]) => (pattern.test(name) ? categories : [])))];
}

// The tournaments of that name or game, latest first: a few hundred light documents, all
// of them for their count
function findTournaments(regex) {
  return Tournament.find({ $or: [{ name: regex }, { gameName: regex }] }, {
    name: 1, game: 1, gameId: 1, gameSlug: 1, gameName: 1, startDate: 1, endDate: 1,
    participantCount: { $size: { $ifNull: ['$participants', []] } }
  }).sort({ startDate: -1 }).lean();
}

// The live streams whose title, channel or game matches, those of a game found and those
// of a player found
async function findStreams(regex, games, players) {
  try {
    const gameIds = new Set(games.map((game) => String(game.id).toLowerCase()));
    const channels = new Set(players.map((player) => String(player.twitch || '').toLowerCase()).filter(Boolean));
    const { streams = [] } = await getAllStreams({ wait: false });
    return streams.filter((stream) => (
      [stream.title, stream.userName, stream.userLogin, stream.gameName].some((text) => text && regex.test(text))
      || gameIds.has(String(stream.gameId || '').toLowerCase())
      || channels.has(String(stream.userLogin || '').toLowerCase())
    ));
  } catch (error) {
    console.warn('Search: live streams unavailable:', error?.message || error);
    return [];
  }
}

// Global search: everything but the tournaments and the page of races is looked for in memory
router.get('/', async (req, res, next) => {
  try {
    const query = String(req.query.q || '').trim().slice(0, 100);
    if (query.length < 2) {
      return res.json({
        query,
        results: { games: [], races: [], tournaments: [], players: [], streams: [] },
        counts: { games: 0, races: 0, tournaments: 0, players: 0, streams: 0, total: 0 }
      });
    }

    const regex = new RegExp(escapeRegex(query), 'i');
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const page = (items) => items.slice(offset, offset + limit);
    // ?type=races&offset=40: the next page of one section (its tab on the search page)
    const type = SECTIONS.includes(req.query.type) ? req.query.type : null;
    const wants = (section) => !type || type === section;

    const [{ games: allGames, labelFor }, { searchEntries }, tournaments, { races, count: raceCount }] = await Promise.all([
      getGamesWithStatsCached(),
      getPlayersList(),
      wants('tournaments') ? findTournaments(regex) : [],
      wants('races') ? searchRaces({ regex, categories: categoriesFromQuery(query), offset, limit }) : { races: [], count: 0 }
    ]);
    const games = allGames.filter((game) => [game.name, game.official?.name, game.id].some((name) => name && regex.test(name)));
    const players = findPlayers(searchEntries, regex, query);
    const streams = wants('streams') ? await findStreams(regex, games, players) : [];

    const counts = {
      games: wants('games') ? games.length : 0,
      tournaments: tournaments.length,
      races: raceCount,
      players: wants('players') ? players.length : 0,
      streams: streams.length
    };

    res.json({
      query,
      results: {
        games: wants('games') ? page(games).map((game) => ({
          id: game.id,
          name: game.name,
          label: gameLabel(game),
          officialName: game.official?.name,
          icon: game.icon
        })) : [],
        tournaments: page(tournaments).map((tournament) => ({
          _id: tournament._id,
          name: tournament.name,
          gameName: tournamentGameLabel(tournament, labelFor),
          startDate: tournament.startDate,
          endDate: tournament.endDate,
          participantCount: tournament.participantCount
        })),
        races: races.map((race) => ({
          _id: race._id,
          name: race.name,
          category: race.category,
          gameName: race.multiworld
            ? multiworldRaceName((race.games || []).map((id) => labelFor(id)), race.category)
            : labelFor(race.category) || categoryLabel(race.category),
          multiworld: race.multiworld || undefined,
          goal: race.goal,
          status: race.status,
          startedAt: race.startedAt,
          entrantCount: race.entrantCount
        })),
        players: wants('players') ? page(players) : [],
        streams: page(streams).map((stream) => ({
          title: stream.title,
          userName: stream.userName,
          userLogin: stream.userLogin,
          url: stream.url,
          thumbnailUrl: stream.thumbnailUrl,
          viewerCount: stream.viewerCount,
          gameId: stream.gameId,
          gameName: stream.gameName
        }))
      },
      counts: { ...counts, total: Object.values(counts).reduce((sum, count) => sum + count, 0) }
    });
  } catch (error) {
    console.error('Search error:', error);
    next(error);
  }
});

module.exports = router;
