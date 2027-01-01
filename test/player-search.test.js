const test = require('node:test');
const assert = require('node:assert/strict');
const { aggregatePlayers } = require('../helpers/players-list');
const { playerSearchEntries, findPlayers } = require('../helpers/player-search');

const raced = (userId, entrantName, category, count, lastRaceAt) => ({
  _id: { userId, entrantName, category }, count, lastRaceAt: new Date(lastRaceAt)
});

const DATA = {
  playerDocs: [
    { userId: 'account1', name: 'Comet', discriminator: '1111', racetimeId: 'account1', racetimeUrl: '/user/account1', twitch: 'comet_live', aliases: ['CometSRL'] },
    { userId: 'account2', name: 'Pixel', discriminator: '2222' },
    { userId: 'account3', name: 'pixel', discriminator: '3333' },
    { userId: 'account4', name: 'Ghost', racetimeDeletedAt: new Date('2030-01-01') },
    { userId: 'account5', name: 'Idle' }
  ],
  raceCounts: [
    raced('account1', 'Asteroid', 'moon', 2, '2028-01-01'),
    raced('account1', 'Comet', 'moon', 4, '2030-01-01'),
    raced(null, 'CometSRL', 'sun', 9, '2015-01-01'),
    raced('account2', 'Pixel', 'moon', 1, '2030-01-01'),
    raced('account3', 'pixel', 'moon', 1, '2030-01-01'),
    raced('account4', 'Phantom', 'moon', 1, '2030-01-01'),
    raced(null, 'Solo Pixel', 'sun', 3, '2015-01-01'),
    // An account that has no profile yet
    raced('account6', 'Newcomer', 'moon', 1, '2030-01-02')
  ],
  tournamentParticipants: [
    { tournamentGameName: 'Moon Diver', participantName: 'TEAM | Meteor', racetimeUserId: 'account1', racetimeName: 'Comet' },
    { tournamentGameName: 'Moon Diver', participantName: 'Unlinked' }
  ],
  gameMaps: {
    displayBySlug: new Map([['moon', 'Moon Diver Randomizer'], ['sun', 'Sun Randomizer']]),
    canonicalIdBySlug: new Map([['moon', 'moon'], ['sun', 'sun']])
  },
  labelFor: (key) => ({ moon: 'Moon Diver Randomizer', 'Moon Diver': 'Moon Diver Randomizer', sun: 'Sun Randomizer' })[key] || null
};
const ENTRIES = playerSearchEntries(DATA, aggregatePlayers(DATA).players);
const search = (query) => findPlayers(ENTRIES, new RegExp(query, 'i'), query);
const names = (query) => search(query).map((player) => player.name);

test('a player is one result, with the races of the players page', () => {
  const [comet, ...others] = search('comet');
  assert.deepEqual(others, []);
  assert.deepEqual(comet, {
    name: 'Comet',
    userId: 'account1',
    racetimeId: 'account1',
    discriminator: '1111',
    racetimeUrl: '/user/account1',
    twitch: 'comet_live',
    racesByGame: [
      { gameId: 'sun', gameSlug: 'sun', gameName: 'Sun Randomizer', count: 9 },
      { gameId: 'moon', gameSlug: 'moon', gameName: 'Moon Diver Randomizer', count: 6 }
    ],
    games: []
  });
});

test('a player is found under the names they raced or entered a bracket under', () => {
  // A former name shows, to tell why the player is there
  assert.deepEqual(search('asteroid').map((player) => [player.name, player.userId]), [['Asteroid', 'account1']]);
  assert.deepEqual(search('cometsrl').map((player) => [player.name, player.userId]), [['CometSRL', 'account1']]);
  // A bracket name leads to the account's own
  assert.deepEqual(search('meteor').map((player) => [player.name, player.userId]), [['Comet', 'account1']]);
  // The racetime id
  assert.deepEqual(names('account5'), ['Idle']);
  assert.deepEqual(search('newcomer').map((player) => [player.name, player.userId, player.racesByGame.length]), [['Newcomer', 'account6', 1]]);
});

test('a player known by name only shows the games seen', () => {
  const [solo] = search('solo');
  assert.deepEqual([solo.name, solo.userId, solo.racesByGame, solo.games], ['Solo Pixel', undefined, [], ['Sun Randomizer']]);
  const [unlinked] = search('unlinked');
  assert.deepEqual([unlinked.name, unlinked.userId, unlinked.games], ['Unlinked', undefined, ['Moon Diver Randomizer']]);
});

test('a deleted account is not found, under any name', () => {
  assert.deepEqual(names('ghost'), []);
  assert.deepEqual(names('phantom'), []);
});

test('the exact name comes first, then the names that start with the query', () => {
  assert.deepEqual(search('pixel').map((player) => player.userId), ['account3', 'account2', undefined]);
  assert.deepEqual(names('pix'), ['pixel', 'Pixel', 'Solo Pixel']);
});
