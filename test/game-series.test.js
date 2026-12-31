const test = require('node:test');
const assert = require('node:assert/strict');
const { seriesOf, seriesNames, sameSeries, listedSeries, seriesOfTitle } = require('../helpers/game-series');

const game = (id, name, series, rest = {}) => ({ id, name, series, ...rest });
const GAMES = [
  game('moon1', 'Moon Quest', 'Moon Quest', { totalRaces: 5, official: { releaseYear: 1990 } }),
  game('moon2', 'Moon Quest II', 'Moon Quest', { totalRaces: 40, official: { releaseYear: 1993 } }),
  game('moonkart', 'Moon Kart', 'Moon Quest', { official: { releaseYear: 1996 } }),
  game('moonkart2', 'Moon Kart Deluxe', 'Moon Quest; Kart Stars', { official: { releaseYear: 2017 } }),
  game('stars', 'Kart Stars', 'Kart Stars'),
  game('alone', 'Lone Island', 'Lone Island'),
  game('none', 'Nowhere')
];
const ids = (id, limit) => sameSeries(GAMES.find((g) => g.id === id), GAMES, limit).map((g) => g.id);

test('a game suggests the others of its series, the closest first', () => {
  // The most played, then the ones of the same years
  assert.deepEqual(ids('moon1'), ['moon2', 'moonkart', 'moonkart2']);
  // Titles with a word in common beyond the name of the series
  assert.deepEqual(ids('moonkart'), ['moonkart2', 'moon2', 'moon1']);
  assert.deepEqual(ids('moon1', 1), ['moon2']);
});

test('a game of two series suggests both', () => {
  assert.deepEqual(seriesOf(GAMES[3]), ['Moon Quest', 'Kart Stars']);
  assert.deepEqual(ids('moonkart2').sort(), ['moon1', 'moon2', 'moonkart', 'stars']);
  assert.deepEqual(ids('stars'), ['moonkart2']);
});

test('nothing without a series, or alone in it; a disabled game is left out', () => {
  assert.deepEqual(ids('none'), []);
  assert.deepEqual(ids('alone'), []);
  const games = GAMES.map((g) => (g.id === 'moon2' ? { ...g, enabled: false } : g));
  assert.deepEqual(sameSeries(games[0], games).map((g) => g.id), ['moonkart', 'moonkart2']);
});

test('rando-list series take the spelling of the site', () => {
  assert.deepEqual(seriesNames(GAMES), ['Moon Quest', 'Kart Stars', 'Lone Island']);
  assert.equal(listedSeries('moon quest Series ', seriesNames(GAMES)), 'Moon Quest');
  assert.equal(listedSeries('Sun Saga Series', seriesNames(GAMES)), 'Sun Saga');
  // Its file of games without a series of their own
  assert.equal(listedSeries('Multi-series'), null);
  assert.deepEqual(seriesOf({ series: 'Multi-series' }), []);
  assert.equal(listedSeries(undefined), null);
});

test('a new game joins the series its title starts with', () => {
  assert.equal(seriesOfTitle('The Moon Quest IV: Eclipse', GAMES), 'Moon Quest');
  assert.equal(seriesOfTitle('Moon Questions', GAMES), undefined);
  assert.equal(seriesOfTitle('Return to Moon Quest', GAMES), undefined);
  // Too few games of the site in this one to go by its name
  assert.equal(seriesOfTitle('Lone Island 2', GAMES), undefined);
  // The longest name wins
  const spinoff = ['a', 'b', 'c'].map((id) => game(id, `Moon Quest Tactics ${id}`, 'Moon Quest Tactics'));
  assert.equal(seriesOfTitle('Moon Quest Tactics 4', [...GAMES, ...spinoff]), 'Moon Quest Tactics');
});
