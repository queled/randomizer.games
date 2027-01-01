const test = require('node:test');
const assert = require('node:assert/strict');
const { raceEntry, mergeEntries, matchingEntries } = require('../services/race-search');

const race = (id, startedAt, more = {}) => raceEntry({
  _id: id, name: `moon/${id}`, category: 'moon', startedAt: startedAt && new Date(startedAt), ...more
});
const ids = (entries) => entries.map((entry) => entry.id);

const RACES = [
  race('late', '2030-03-01', { goal: 'Beat the Queen', category: 'sun' }),
  race('middle', '2030-02-01', { info: 'Practice (seed 1+1)' }),
  race('early', '2030-01-01', { category: 'team', games: ['star', 'sun'] }),
  race('undated', null, { goal: null })
];

test('races are found in their name, goal, info or category, whatever the case, in order', async () => {
  const search = (text, categories) => matchingEntries(RACES, new RegExp(text, 'i'), categories).then(ids);
  assert.deepEqual(await search('queen'), ['late']);
  assert.deepEqual(await search('seed 1\\+1'), ['middle']);
  assert.deepEqual(await search('MOON/'), ['late', 'middle', 'early', 'undated']);
  assert.deepEqual(await search('null'), []);
  // The categories a query stands for: the race's own, or a game of a multiworld race
  assert.deepEqual(await search('nothing', ['sun']), ['late', 'early']);
  assert.deepEqual(await search('practice', ['star']), ['middle', 'early']);
});

test('every race is looked at, other requests being answered in between', async () => {
  const many = Array.from({ length: 50001 }, (_, i) => ({ ...RACES[1], id: String(i) }));
  let turns = 0;
  let searching = true;
  const count = () => { turns += 1; if (searching) setImmediate(count); };
  setImmediate(count);
  const found = await matchingEntries(many, /practice/i);
  searching = false;
  assert.equal(found.length, 50001);
  assert.equal(found.at(-1).id, '50000');
  assert.ok(turns >= 2);
});

test('a changed race takes the place of its old version, a new one comes in by date', async () => {
  const merged = mergeEntries(RACES, [
    race('undated', '2030-02-15', { goal: 'Now started' }),
    race('middle', '2030-02-01', { info: 'Cancelled' }),
    race('new', '2030-01-15')
  ]);
  assert.deepEqual(ids(merged), ['late', 'undated', 'middle', 'new', 'early']);
  assert.deepEqual(ids(await matchingEntries(merged, /practice|now started/i)), ['undated']);
  assert.deepEqual(ids(mergeEntries(RACES, [])), ids(RACES));
});
