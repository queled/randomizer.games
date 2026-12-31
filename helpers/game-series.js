// Games of the same series (Game.series), suggested at the bottom of a game page.
// A game belonging to two series names both, separated by a semicolon: a line
// break would be lost in the admin's one-line field.

// The file where rando-list keeps the games without a series of their own
const CATCH_ALL = /^multi-series$/i;

const seriesOf = (game) => String(game?.series || '').split(/[;\n]/).map((name) => name.trim()).filter((name) => name && !CATCH_ALL.test(name));

// Every name in use, in the spelling of the site
const seriesNames = (games) => [...new Set(games.flatMap(seriesOf))];

const SMALL_WORDS = new Set(['the', 'of', 'and', 'in', 'to', 'an', 'for', 'on', 'at', 'by', 'from', 'with', 'randomizer', 'randomiser', 'series', 'edition', 'version']);
const NUMBER = /^(\d+|[ivx]+)$/;

function plainWords(name) {
  return String(name || '')
    .normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// Words that tell a title apart: neither numbers nor small words
const titleWords = (name) => plainWords(name).filter((word) => word.length > 1 && !SMALL_WORDS.has(word) && !NUMBER.test(word));

/**
 * The other games of the game's series, the closest first: titles with the most
 * words in common beyond the name of the series, then the most played, then the
 * ones released around the same time.
 */
function sameSeries(game, games, limit = 12) {
  const series = new Set(seriesOf(game));
  if (!series.size) return [];
  const seriesWords = new Set([...series].flatMap(titleWords));
  const wordsOf = (g) => new Set([g.name, g.official?.name].flatMap(titleWords).filter((word) => !seriesWords.has(word)));
  const words = wordsOf(game);
  const year = game.official?.releaseYear;

  return games
    .filter((other) => other.id !== game.id && other.enabled !== false && seriesOf(other).some((name) => series.has(name)))
    .map((other) => ({
      game: other,
      shared: [...wordsOf(other)].filter((word) => words.has(word)).length,
      races: other.totalRaces || 0,
      tournaments: other.totalTournaments || 0,
      years: year && other.official?.releaseYear ? Math.abs(other.official.releaseYear - year) : Infinity
    }))
    .sort((a, b) => (b.shared - a.shared)
      || (b.races - a.races)
      || (b.tournaments - a.tournaments)
      || (a.years === b.years ? 0 : a.years - b.years)
      || String(a.game.name).localeCompare(String(b.game.name), 'en'))
    .slice(0, limit)
    .map((entry) => entry.game);
}

/**
 * The series rando-list files a game under, as the site spells it: `known` are the
 * names in use. Null for its catch-all file.
 */
function listedSeries(name, known = []) {
  const series = String(name || '').trim().replace(/\s+series$/i, '');
  if (!series || CATCH_ALL.test(series)) return null;
  return known.find((other) => other.toLowerCase() === series.toLowerCase()) || series;
}

// Fewer games of the site in a series: its name could be any title's first word
const MIN_GAMES = 3;

/**
 * The series a new game belongs to by its title, when it starts with the name of
 * one of the site's series, the longest first. Undefined without any.
 */
function seriesOfTitle(title, games) {
  const words = (name) => plainWords(name).filter((word, i) => i > 0 || word !== 'the');
  const start = words(title);
  return seriesNames(games)
    .filter((name) => words(name).length && words(name).every((word, i) => word === start[i]))
    .filter((name) => games.filter((game) => seriesOf(game).includes(name)).length >= MIN_GAMES)
    .sort((a, b) => b.length - a.length)[0];
}

module.exports = { seriesOf, seriesNames, sameSeries, listedSeries, seriesOfTitle };
