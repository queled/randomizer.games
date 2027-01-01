const test = require('node:test');
const assert = require('node:assert/strict');
const { gameCover, gameEntry, gameCard } = require('../helpers/game-list');
const { gameLabel } = require('../helpers/game-label');

const game = {
  _id: '0123456789abcdef01234567',
  id: 'nova&co',
  name: 'Nova',
  official: { name: 'Nova Quest', releaseDate: '1999-05-01T00:00:00.000Z', releaseYear: 1999, website: '' },
  randomizer: { displayName: 'Nova Quest Randomizer', shortName: 'NQ Randomizer', tinyName: 'NQR', name: 'NovaRando', description: 'Long text' },
  integrations: { racetime: { gameSlug: 'nova', gameSlugs: ['nova', 'nova-ladder'], goalFilters: {} }, twitch: { categoryId: '1' } },
  resources: { sites: [{ name: 'Nova site', url: 'https://nova.example/' }], guides: [{ url: 'https://guide.example/' }] },
  totalRaces: 12,
  totalTournaments: 3,
  lastRaceAt: null
};
const json = (value) => JSON.parse(JSON.stringify(value));

test('a game named on a page: its names, its racetime categories, its cover', () => {
  const entry = json(gameEntry(game, new Set(['nova&co'])));
  assert.deepEqual(entry, {
    id: 'nova&co',
    name: 'Nova',
    official: { name: 'Nova Quest' },
    randomizer: { displayName: 'Nova Quest Randomizer', shortName: 'NQ Randomizer' },
    integrations: { racetime: { gameSlug: 'nova', gameSlugs: ['nova', 'nova-ladder'] } },
    cover: '/assets/covers/nova%26co.webp'
  });
  assert.equal(gameLabel(entry), gameLabel(game));
});

test('a game with little known of it', () => {
  const bare = { id: 'Bare', name: 'Bare' };
  assert.equal(gameCover(bare, new Set(['bare'])), '/assets/covers/bare.webp');
  assert.deepEqual(json(gameEntry(bare, new Set())), { id: 'Bare', name: 'Bare', official: {}, randomizer: {}, cover: null });
  assert.equal(gameCard(bare).website, undefined);
});

test('a card: every name, the release date, the official site and the counts', () => {
  const card = json(gameCard(game));
  assert.deepEqual(card.official, { name: 'Nova Quest', releaseDate: '1999-05-01T00:00:00.000Z', releaseYear: 1999 });
  assert.deepEqual(card.randomizer, { displayName: 'Nova Quest Randomizer', shortName: 'NQ Randomizer', tinyName: 'NQR', name: 'NovaRando' });
  assert.equal(card.website, 'https://nova.example/');
  assert.deepEqual([card.totalRaces, card.totalTournaments], [12, 3]);
  assert.equal(card.resources, undefined);
});
