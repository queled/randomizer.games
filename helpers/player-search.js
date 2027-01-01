/**
 * Players found by text (/api/search), told apart as on every page
 * (helpers/player-identity.js) and looked for under each name they are known by.
 */
const { tournamentGameLabel } = require('./game-label');
const { normalizePlayerName } = require('./player-aliases');
const { accountKey, buildPlayerIdentity, nameKey } = require('./player-identity');

/**
 * Everyone a search can find: { player, racedNames, bracketNames }, sorted by name.
 * `player` is the result as the page gets it, under the current name; the other names come
 * from the races, latest first, and from the brackets. Deleted racetime accounts are left
 * out, as on the players page.
 * @param data what the players list is made from (routes/players.js)
 * @param listed the players of that list (helpers/players-list.js), for their most raced games
 */
function playerSearchEntries({ playerDocs, raceCounts, tournamentParticipants, labelFor }, listed) {
  const identity = buildPlayerIdentity(playerDocs);
  const docs = new Map(playerDocs.filter((doc) => doc.userId).map((doc) => [accountKey(doc.userId), doc]));
  const mostRaced = new Map(listed.map((player) => [
    player.userId ? accountKey(player.userId) : nameKey(normalizePlayerName(player.name)),
    player.racesByGame
  ]));

  const entries = new Map();
  const entryOf = (key) => {
    if (!key || docs.get(key)?.racetimeDeletedAt) return null;
    // Raced names with the time of their latest race
    if (!entries.has(key)) entries.set(key, { raced: new Map(), brackets: new Set(), games: new Set() });
    return entries.get(key);
  };

  for (const key of docs.keys()) entryOf(key);
  for (const { _id: { userId, entrantName, category }, lastRaceAt } of raceCounts) {
    const entry = entryOf(identity.keyOfEntrant({ userId, userName: entrantName }));
    if (!entry) continue;
    entry.raced.set(entrantName, Math.max(entry.raced.get(entrantName) || 0, Number(lastRaceAt) || 0));
    entry.games.add(labelFor(category) || category);
  }
  for (const row of tournamentParticipants) {
    const { racetimeUserId, racetimeName, participantName } = row;
    const entry = entryOf(identity.keyOfParticipant({ racetimeUserId, racetimeName, name: participantName }));
    if (!entry) continue;
    for (const name of [racetimeName, participantName]) if (name) entry.brackets.add(name);
    const game = tournamentGameLabel({
      game: row.tournamentGame, gameId: row.tournamentGameId, gameSlug: row.tournamentGameSlug, gameName: row.tournamentGameName
    }, labelFor);
    if (game) entry.games.add(game);
  }

  return [...entries].map(([key, { raced, brackets, games }]) => {
    const doc = docs.get(key);
    const userId = key.startsWith('u:') ? key.slice(2) : undefined;
    const racedNames = [...raced].sort((a, b) => b[1] - a[1]).map(([name]) => name);
    const bracketNames = [...brackets];
    const racesByGame = mostRaced.get(key) || [];
    return {
      player: {
        name: doc?.name || racedNames[0] || bracketNames[0],
        discriminator: doc?.discriminator || undefined,
        userId,
        racetimeId: doc?.racetimeId || userId,
        racetimeUrl: doc?.racetimeUrl,
        twitch: doc?.twitch,
        racesByGame,
        // The games alone, for a player whose races are not counted per game
        games: racesByGame.length ? [] : [...games]
      },
      racedNames,
      bracketNames
    };
  }).sort((a, b) => String(a.player.name).localeCompare(String(b.player.name))
    || String(a.player.userId).localeCompare(String(b.player.userId)));
}

/**
 * The players whose current name, racetime id, former racetime name or bracket name
 * matches: the exact name first, then the names that start with the query. One found
 * under a former name shows it, so the result tells why it is there.
 */
function findPlayers(entries, regex, query) {
  const wanted = normalizePlayerName(query);
  const found = [];
  for (const { player, racedNames, bracketNames } of entries) {
    const isCurrent = regex.test(player.name) || (player.racetimeId && regex.test(player.racetimeId));
    const formerName = isCurrent ? undefined : racedNames.find((name) => regex.test(name));
    if (!isCurrent && !formerName && !bracketNames.some((name) => regex.test(name))) continue;

    const result = formerName ? { ...player, name: formerName } : player;
    const name = normalizePlayerName(result.name);
    const rank = name === wanted ? 0 : name.startsWith(wanted) ? 1 : 2;
    found.push({ result, rank: 2 * rank + (isCurrent ? 0 : 1) });
  }
  return found.sort((a, b) => a.rank - b.rank).map(({ result }) => result);
}

module.exports = { playerSearchEntries, findPlayers };
