const { Game } = require('../models');

async function findGameForTournament({ providedGameSlug, providedGameId, tournamentName, tournamentDescription }) {
  // Only plain values reach the queries: the ids may come from a request body.
  // A number stays accepted (Challonge's own game id) and is looked up as text.
  const gameSlug = typeof providedGameSlug === 'string' ? providedGameSlug : null;
  const gameId = typeof providedGameId === 'string' || typeof providedGameId === 'number' ? String(providedGameId) : null;

  // 1) explicit slug param
  if (gameSlug) {
    const g = await Game.findOne({ id: gameSlug });
    if (g) return { gameId: g._id, gameSlug: g.id };
  }

  // 2) legacy/objectId
  if (gameId && /^[a-f0-9]{24}$/.test(gameId)) {
    const g = await Game.findById(gameId);
    if (g) return { gameId: g._id, gameSlug: g.id };
  }

  // 3) try find by slug equal to providedGameId
  if (gameId) {
    const g = await Game.findOne({ id: gameId });
    if (g) return { gameId: g._id, gameSlug: g.id };
  }

  // 4) heuristic on name/description
  const text = ((tournamentName || '') + ' ' + (tournamentDescription || '')).toLowerCase();
  const games = await Game.find({}).lean();
  // Whole-word match: a short slug or name must not hit inside a longer word
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hasWord = (needle, suffix = '') => !!needle && new RegExp(`(^|[^a-z0-9])${escape(needle.trim())}${suffix}([^a-z0-9]|$)`).test(text);
  const pick = (test) => {
    const g = games.find(test);
    return g ? { gameId: g._id, gameSlug: g.id } : null;
  };
  // Full name first, so a full title is not taken by a game whose name is only its prefix
  return pick(g => g.name && hasWord(g.name.toLowerCase()))
    // Slugs also match their rando abbreviation: "<slug>r" → <slug>
    || pick(g => hasWord(g.id.toLowerCase(), 'r?'))
    || pick(g => g.name && hasWord(g.name.toLowerCase().split(':')[0]));
}

module.exports = findGameForTournament;
