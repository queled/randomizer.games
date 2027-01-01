const test = require('node:test');
const assert = require('node:assert/strict');
const { categoriesOfGames, remainingCategories, gameOfStream, namesToFind, drawsSomething } = require('../helpers/twitch-categories');
const { isRandomizerStream } = require('../helpers/stream-detection');

// Sheets of a base game, of a hack that shares its category, and of a combo of two games
const sheets = [
  { id: 'smgd', name: 'A Hack', integrations: { twitch: { categoryId: '7595' } } },
  { id: 'sm', name: 'Base Game', integrations: { twitch: { categoryId: '7595' }, racetime: { gameSlug: 'bg2r' } } },
  { id: 'smz3', name: 'A Combo' },
  { id: 'no-category', name: 'Unlisted Game', integrations: { racetime: { gameSlugs: ['any', 'ug2r'], goalFilters: { any: 'rando' } } } }
];
const byId = (...args) => new Map(categoriesOfGames(...args).map(category => [category.id, category]));

test('the categories of a game are those of its sheet, the others it is streamed under, or found by name', () => {
  assert.deepEqual(namesToFind(sheets), ['Unlisted Game']);
  const categories = byId(sheets, new Map([['Unlisted Game', '42']]));
  const games = id => categories.get(id).games.map(game => game.id);
  assert.deepEqual(games('7595'), ['smgd', 'sm', 'smz3']);
  assert.deepEqual(categories.get('7595').gameIds, ['smgd', 'sm', 'smz3']);
  assert.deepEqual(games('9435'), ['smz3']);
  assert.deepEqual(games('42'), ['no-category']);
});

test('a racetime.gg category shared with the original game does not name the randomizer', () => {
  const [{ slugs }] = byId(sheets, new Map([['Unlisted Game', '42']])).get('42').games;
  assert.deepEqual(slugs, ['ug2r']);
});

test('a shared category: the game the title names, else the one the others derive from', () => {
  const category = byId(sheets).get('7595');
  assert.equal(gameOfStream('Golden Dawn randomizer', category), 'smgd');
  assert.equal(gameOfStream('SMZ3 race', category), 'smz3');
  assert.equal(gameOfStream('Randomizer race', category), 'sm');
  assert.equal(gameOfStream('', category), 'sm');
});

test('a category whose every game has to be named goes to the first of them', () => {
  assert.equal(gameOfStream('Randomizer', byId(sheets).get('9435')), 'smz3');
});

test('a catch-all category tells no game but the one its title names', () => {
  const categories = byId(sheets);
  const archipelago = categories.get('1062834287');
  assert.equal(archipelago.all, true);
  assert.equal(gameOfStream('BG2R and more', archipelago), null);

  const retro = categories.get('27284');
  assert.equal(gameOfStream('BG2R race', retro), 'sm');
  assert.equal(gameOfStream('Unlisted Game Randomizer: day 2', retro), 'no-category');
  assert.equal(gameOfStream('Another Game Randomizer', retro), null);
  assert.equal(isRandomizerStream({ title: 'Cozy evening', tags: ['Randomizer'] }, retro.rules), false);
});

test('a category followed without a sheet has its own name, until a sheet takes it', () => {
  const remake = byId(sheets).get('2067181260');
  assert.ok(remake.name);
  assert.equal(gameOfStream('Randomizer', remake), null);
  // The original has a category of the same name, which some take for this one
  assert.equal(gameOfStream('SoH Randomizer', remake), 'oot');
  assert.deepEqual(remake.gameIds, ['ootmm', 'oot']);
  assert.equal(gameOfStream('Remake Randomizer, after the N64 one', remake), null);
  const withSheet = byId([...sheets, { id: 'the-remake', name: 'The Remake', integrations: { twitch: { categoryId: '2067181260' } } }]);
  assert.equal(gameOfStream('Randomizer', withSheet.get('2067181260')), 'the-remake');
});

test('the rest of Twitch: only sure words, and the game named before "Randomizer"', () => {
  const rest = remainingCategories(sheets);
  assert.equal(isRandomizerStream({ title: 'Base Game Randomizer' }, rest.rules), true);
  assert.equal(isRandomizerStream({ title: 'rando things', tags: ['Randomizer'] }, rest.rules), false);
  assert.equal(gameOfStream('Base Game Randomizer', rest), 'sm');
  assert.equal(gameOfStream('Other Game Randomizer', rest), null);
  assert.equal(gameOfStream('Iron Mon', remainingCategories([...sheets, { id: 'upkmn', name: 'A Series' }])), 'upkmn');
});

test('a "randomizer" draws a team or a loadout in sports and online shooters', () => {
  assert.equal(drawsSomething('Football Manager 99'), true);
  assert.equal(drawsSomething('Some Adventure'), false);
  assert.equal(drawsSomething(undefined), false);
});
