const test = require('node:test');
const assert = require('node:assert/strict');
const {
  findMatchingGame, matchStartGGGame, hasRandomizerSignal, organiserTournamentsToReview, parseChallongeRef
} = require('../scripts/discover-tournaments');

const lantern = {
  id: 'lanternvalley',
  name: 'Lantern Valley',
  official: { name: 'Lantern Valley: The Long Night' },
  randomizer: { shortName: 'LVR', tinyName: 'LNVL', displayName: 'Lantern Valley Randomizer' },
  integrations: { startgg: { videogameId: 9001 } }
};
const tower = {
  id: 'towerofechoes',
  name: 'Tower of Echoes',
  randomizer: { displayName: 'Tower of Echoes Randomizer' },
  integrations: { startgg: { videogameId: 9002 } }
};
const event = (name, gameId, gameName) => ({ name, game: { id: gameId, name: gameName } });

test('start.gg search: the game of the event is the surest sign', () => {
  const found = matchStartGGGame({ name: 'Spring Cup', events: [event('Main', 9002, 'Tower of Echoes')] }, [lantern, tower]);
  assert.deepEqual([found.game.id, found.reason], ['towerofechoes', 'startggGameId']);
});

test('start.gg search: an event game named like ours counts when its id differs', () => {
  const found = matchStartGGGame({ name: 'Spring Cup', events: [event('Main', 1, 'lantern valley')] }, [lantern, tower]);
  assert.deepEqual([found.game.id, found.reason], ['lanternvalley', 'startggGameName']);
});

test('start.gg search: a short name only matches as a whole word', () => {
  const named = name => matchStartGGGame({ name, events: [event('Main', 1, 'Some Other Game')] }, [lantern]);
  assert.equal(named('LNVL Weekly #4')?.reason, 'alias');
  assert.equal(named('Lantern Valley Randomizer Summer League')?.reason, 'alias');
  assert.equal(named('MyLNVLOpen'), null);
  // The bare name of the base game is not enough: a speedrun or casual event of it
  assert.equal(named('Lantern Valley Monthly'), null);
});

test('discovery: a start.gg game id that is none of ours rules the text out', () => {
  const tournament = { name: 'Lantern Valley Randomizer Open', events: [event('Main', 4242, 'Another Game')] };
  assert.equal(findMatchingGame(tournament, [lantern, tower]), null);
  // Without any configured id, the names are read
  const noIds = [{ ...lantern, integrations: {} }];
  assert.equal(findMatchingGame(tournament, noIds)?.game.id, 'lanternvalley');
});

test('discovery: a randomizer signal is a word of the name, or a randomizer alias of the game', () => {
  assert.equal(hasRandomizerSignal({ name: 'Echoes Multiworld Cup' }, []), true);
  assert.equal(hasRandomizerSignal({ name: 'Tower Archipelago Night' }, []), true);
  assert.equal(hasRandomizerSignal({ name: 'LVR Winter Bracket' }, [lantern]), true);
  assert.equal(hasRandomizerSignal({ name: 'Lantern Valley Any% Race' }, [lantern]), false);
});

test('organisers: their unnamed tournaments on a game are reviewed when a quarter of them on it are stored', () => {
  const t = (slug, gameId, name = 'Weekly') => ({ slug, name, events: [event('Main', gameId, 'Game')] });
  const listed = [
    t('tournament/a1', 1), t('tournament/a2', 1), t('tournament/a3', 1), t('tournament/a4', 1),
    t('tournament/b1', 2), t('tournament/b2', 2), t('tournament/b3', 2), t('tournament/b4', 2), t('tournament/b5', 2)
  ];
  const known = new Set(['tournament/a1', 'tournament/b1']);
  // Game 1: 1 stored out of 4 → its others are reviewed; game 2: 1 out of 5 → a club of the base game
  assert.deepEqual(organiserTournamentsToReview(listed, known).map(x => x.slug), ['tournament/a2', 'tournament/a3', 'tournament/a4']);
});

test('organisers: a tournament named like a randomizer is left to the search, a stored one is not listed', () => {
  const listed = [
    { slug: 'tournament/s', name: 'Weekly', events: [event('Main', 1, 'Game')] },
    { slug: 'tournament/r', name: 'Rando Weekly', events: [event('Main', 1, 'Game')] },
    { slug: 'tournament/x', name: 'Weekly 2', events: [event('Main', 1, 'Game')] }
  ];
  assert.deepEqual(organiserTournamentsToReview(listed, new Set(['tournament/s'])).map(x => x.slug), ['tournament/x']);
  assert.deepEqual(organiserTournamentsToReview(listed, new Set()), []);
});

test('a bracket URL gives its API id, with the community subdomain', () => {
  assert.deepStrictEqual(parseChallongeRef('https://challonge.com/examplecup'), {
    apiId: 'examplecup', url: 'https://challonge.com/examplecup'
  });
  assert.deepStrictEqual(parseChallongeRef('https://somecommunity.challonge.com/examplecup'), {
    apiId: 'somecommunity-examplecup', url: 'https://somecommunity.challonge.com/examplecup'
  });
});

test('the language prefix of a bracket URL is left out, whatever its spelling', () => {
  for (const prefix of ['de', 'pt-BR', 'pt_BR']) {
    assert.deepStrictEqual(parseChallongeRef(`https://somecommunity.challonge.com/${prefix}/examplecup`), {
      apiId: 'somecommunity-examplecup', url: 'https://somecommunity.challonge.com/examplecup'
    });
  }
});
