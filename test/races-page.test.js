const test = require('node:test');
const assert = require('node:assert/strict');
const { splitPage, findRacesPage } = require('../helpers/races-page');

test('a page lies in the races under way, the others, or both', () => {
  const at = (page) => splitPage({ page, limit: 10, first: 13 });
  assert.deepEqual(at(1), { first: { skip: 0, limit: 10 }, others: { skip: 0, limit: 0 } });
  assert.deepEqual(at(2), { first: { skip: 10, limit: 3 }, others: { skip: 0, limit: 7 } });
  assert.deepEqual(at(3), { first: { skip: 20, limit: 0 }, others: { skip: 7, limit: 10 } });
});

// The few MongoDB operators used here, on an array
const matches = (race, query) => Object.entries(query).every(([key, wanted]) => {
  if (key === '$and') return wanted.every((part) => matches(race, part));
  if (wanted?.$in) return wanted.$in.includes(race[key]);
  if (wanted?.$nin) return !wanted.$nin.includes(race[key]);
  return race[key] === wanted;
});
const raceModel = (races) => ({
  estimatedDocumentCount: async () => races.length,
  countDocuments: async (query) => races.filter((race) => matches(race, query)).length,
  find(query) {
    let found = races.filter((race) => matches(race, query));
    const cursor = {
      sort: ({ startedAt }) => { found.sort((a, b) => startedAt * (a.startedAt - b.startedAt)); return cursor; },
      skip: (n) => { found = found.slice(n); return cursor; },
      limit: (n) => { found = found.slice(0, n); return cursor; },
      lean: async () => found
    };
    return cursor;
  }
});

const STATUSES = ['finished', 'open', 'finished', 'cancelled', 'in_progress', 'finished', 'open'];
const races = Array.from({ length: 70 }, (_, i) => ({ id: i, startedAt: (i * 37) % 70, status: STATUSES[i % 7], category: i % 2 ? 'a' : 'b' }));
const isFirst = (race) => race.status === 'open' || race.status === 'in_progress';
const expected = (query) => races.filter((race) => matches(race, query))
  .sort((a, b) => isFirst(b) - isFirst(a) || b.startedAt - a.startedAt);

test('races under way or open first, then the others, each from the latest', async () => {
  for (const query of [{}, { category: 'a' }, { category: 'c' }, { status: 'finished' }]) {
    const all = expected(query);
    for (let page = 1; page <= 9; page++) {
      const result = await findRacesPage(raceModel(races), query, { page, limit: 9 });
      assert.deepEqual(result.races.map((race) => race.id), all.slice((page - 1) * 9, page * 9).map((race) => race.id));
      assert.equal(result.total, all.length);
    }
  }
});
