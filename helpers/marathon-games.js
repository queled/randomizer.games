/**
 * The site's game of a marathon run (scripts/sync-gdq-runs.js, scripts/sync-esa-runs.js):
 *   - the Twitch category of the run, when given, among the games' Twitch
 *     categories (when several games share it, the one the run names, else
 *     the game whose official name is that category: the base game rather than its hacks);
 *   - else its name, "Randomizer" and "BONUS GAME n -" aside, against the
 *     games' names;
 *   - hints for names neither finds (combo randomizers).
 */

// Run name → game id, for names the Twitch category and game names do not find
const GAME_HINTS = [
  [/link to the past.*super metroid|super metroid.*link to the past/i, 'smz3'],
  [/kingdom hearts (2|ii) final mix/i, 'kh2fm']
];

// Fields of the games the matcher reads
const GAME_FIELDS = '_id id name official.name randomizer.displayName integrations.twitch.categoryName';

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');

// "BONUS GAME 2 - Game Name Randomizer" → "Game Name"
function cleanName(name) {
  return String(name || '').replace(/\s+/g, ' ').replace(/^bonus game\s*\d*\s*-\s*/i, '').replace(/\s*\brandomi[sz]er\b\s*/ig, ' ').trim();
}

/**
 * games → (run → game or null), run: { name, twitch_name? }.
 * `hints` come before GAME_HINTS: [[regex on the name, game id]].
 */
function gameMatcher(games, hints = []) {
  const byId = new Map(games.map(g => [g.id, g]));
  const byTwitch = new Map();
  const byName = new Map();
  for (const g of games) {
    const category = norm(g.integrations?.twitch?.categoryName);
    if (category) byTwitch.set(category, [...(byTwitch.get(category) || []), g]);
    for (const n of [g.name, g.official?.name, g.randomizer?.displayName].map(norm).filter(Boolean)) {
      if (!byName.has(n)) byName.set(n, g);
    }
  }
  const allHints = [...hints, ...GAME_HINTS];
  return run => {
    const hint = allHints.find(([re]) => re.test(run.name));
    if (hint) return byId.get(hint[1]) || null;
    const category = norm(run.twitch_name);
    const sameCategory = category ? byTwitch.get(category) || [] : [];
    const named = byName.get(norm(cleanName(run.name)));
    if (sameCategory.length) {
      // Several games share the category (a game and its remaster, its hacks): the run's name, else the category's own game
      return (named && sameCategory.includes(named) ? named : null)
        || sameCategory.find(g => norm(g.official?.name) === category || norm(g.name) === category) || sameCategory[0];
    }
    return named || null;
  };
}

module.exports = { GAME_FIELDS, gameMatcher, cleanName, norm };
