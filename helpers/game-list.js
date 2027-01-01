// The games as the pages that list or name them need them: the whole documents (links,
// guides, integrations…) weigh more than 3 MB, for a few names, dates and counts.

const { coverPublicUrl } = require('./game-covers');
const { pickOfficialSite } = require('./official-site');

// Undefined fields are left out of the JSON
const text = (value) => value || undefined;

/** What it takes to name a game (gameLabel) and to find it by racetime category. */
function gameNames(game) {
  const { gameSlug, gameSlugs } = game.integrations?.racetime || {};
  return {
    id: game.id,
    name: game.name,
    official: { name: text(game.official?.name) },
    randomizer: { displayName: text(game.randomizer?.displayName), shortName: text(game.randomizer?.shortName) },
    integrations: gameSlug || gameSlugs?.length
      ? { racetime: { gameSlug: text(gameSlug), gameSlugs: gameSlugs?.length ? gameSlugs : undefined } }
      : undefined
  };
}

/** The address of a game's cover, null without one: `covers` holds the ids of the games that have one. */
function gameCover(game, covers) {
  const id = String(game.id).toLowerCase();
  return covers.has(id) ? coverPublicUrl(id) : null;
}

/** gameNames and the cover. */
const gameEntry = (game, covers) => ({ ...gameNames(game), cover: gameCover(game, covers) });

/** gameNames and what a card of the games list shows, sorts and searches. */
function gameCard(game) {
  const names = gameNames(game);
  return {
    ...names,
    official: { ...names.official, releaseDate: text(game.official?.releaseDate), releaseYear: text(game.official?.releaseYear) },
    randomizer: { ...names.randomizer, tinyName: text(game.randomizer?.tinyName), name: text(game.randomizer?.name) },
    website: text(pickOfficialSite(game.resources || {})?.url),
    totalRaces: game.totalRaces,
    totalTournaments: game.totalTournaments
  };
}

module.exports = { gameCover, gameEntry, gameCard };
