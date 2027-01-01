const test = require('node:test');
const assert = require('node:assert/strict');
const { raceEntry, indexEntries, updateEntries, findEntries } = require('../services/race-search');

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
  const search = async (text, categories) => (await findEntries(RACES, { regex: new RegExp(text, 'i'), categories })).ids;
  assert.deepEqual(await search('queen'), ['late']);
  assert.deepEqual(await search('seed 1\\+1'), ['middle']);
  assert.deepEqual(await search('MOON/'), ['late', 'middle', 'early', 'undated']);
  assert.deepEqual(await search('null'), []);
  // The categories a query stands for: the race's own, or a game of a multiworld race
  assert.deepEqual(await search('nothing', ['sun']), ['late', 'early']);
  assert.deepEqual(await search('practice', ['star']), ['middle', 'early']);
});

test('every race is looked at, other requests being answered in between', async () => {
  const many = Array.from({ length: 150001 }, (_, i) => ({ ...RACES[1], id: String(i) }));
  let turns = 0;
  let searching = true;
  const count = () => { turns += 1; if (searching) setImmediate(count); };
  setImmediate(count);
  const found = await findEntries(many, { regex: /practice/i });
  searching = false;
  assert.equal(found.count, 150001);
  assert.equal(found.ids.at(-1), '150000');
  assert.ok(turns >= 2);
});

test('one page of the races found comes with the count of them all', async () => {
  const page = (offset, limit) => findEntries(RACES, { regex: /moon/i, offset, limit });
  assert.deepEqual(await page(0, 2), { ids: ['late', 'middle'], count: 4 });
  assert.deepEqual(await page(2, 2), { ids: ['early', 'undated'], count: 4 });
  assert.deepEqual(await page(4, 2), { ids: [], count: 4 });
});

test('a changed race takes the place of its old version, a new one comes in by date', async () => {
  const texts = indexEntries(RACES.map((entry) => ({ ...entry })).reverse());
  assert.deepEqual(ids(texts.entries), ids(RACES));
  const before = texts.entries;
  updateEntries(texts, [
    race('undated', '2030-02-15', { goal: 'Now started' }),
    race('middle', '2030-02-01', { info: 'Cancelled' }),
    race('new', '2030-01-15')
  ]);
  assert.deepEqual(ids(texts.entries), ['late', 'undated', 'middle', 'new', 'early']);
  assert.deepEqual((await findEntries(texts.entries, { regex: /practice|now started/i })).ids, ['undated']);
  // A search under way goes on with the list it had
  assert.deepEqual(ids(before), ids(RACES));

  // The new one is known from then on, and no longer multiworld once its games are gone
  updateEntries(texts, [race('new', '2030-04-01', { games: ['star'] })]);
  assert.deepEqual(ids(texts.entries), ['new', 'late', 'undated', 'middle', 'early']);
  assert.deepEqual((await findEntries(texts.entries, { regex: /nothing/, categories: ['star'] })).ids, ['new', 'early']);
  updateEntries(texts, [race('new', '2030-04-01')]);
  assert.deepEqual((await findEntries(texts.entries, { regex: /nothing/, categories: ['star'] })).ids, ['early']);
  updateEntries(texts, []);
  assert.equal(texts.entries.length, 5);
});
