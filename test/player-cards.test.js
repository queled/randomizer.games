const test = require('node:test');
const assert = require('node:assert/strict');
const { playerCards } = require('../helpers/players-list');

const player = (name, userId, lastRaceAt, more = {}) => ({
  name,
  discriminator: '1234',
  games: ['Nova'],
  tournamentsCount: 2,
  tournaments: [],
  racesByGame: [{ gameId: 'nova', gameSlug: 'nova-ladder', gameName: 'Nova', count: 4 }],
  totalRaces: 4,
  lastRaceAt: lastRaceAt && new Date(lastRaceAt),
  racetimeUrl: '/user/x',
  racetimeId: userId,
  userId,
  twitch: 'channel',
  ...more
});

test('the cards of the players, latest racers first', () => {
  const { players, total } = JSON.parse(JSON.stringify(playerCards({
    players: [
      player('Anna', 'account1', '2026-01-01T00:00:00Z'),
      player('Zed', 'account2', '2026-05-01T00:00:00Z'),
      player('Bob', null, '2026-05-01T00:00:00Z', { racetimeId: null, racetimeUrl: null, discriminator: null }),
      player('Never', 'account3', null)
    ],
    total: 4
  })));
  assert.equal(total, 4);
  assert.deepEqual(players.map((card) => card.name), ['Bob', 'Zed', 'Anna', 'Never']);
  // Only what a card shows
  assert.deepEqual(players[1], {
    name: 'Zed',
    userId: 'account2',
    racesByGame: [{ gameId: 'nova', gameName: 'Nova', count: 4 }],
    totalRaces: 4,
    lastRaceAt: '2026-05-01T00:00:00.000Z'
  });
  assert.equal('userId' in players[0], false);
});

test('the discriminator tells apart the accounts of one name only', () => {
  const { players } = playerCards({
    players: [
      player('Pixel', 'account1', '2026-03-01'),
      player('pixel', 'account2', '2026-02-01', { discriminator: null }),
      player('Solo', 'account3', '2026-01-01')
    ],
    total: 3
  });
  assert.deepEqual(players.map((card) => [card.userId, card.discriminator]), [['account1', '1234'], ['account2', undefined], ['account3', undefined]]);
});
