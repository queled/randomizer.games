const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { buildRacesListFilter } = require('../helpers/races-list-filter');

const TOURNAMENT_ID = '0123456789abcdef01234567';

test('the tournament id is an ObjectId, as the aggregation does not cast it', () => {
  const { filter } = buildRacesListFilter({ tournamentId: TOURNAMENT_ID });
  assert.ok(filter.tournamentId instanceof mongoose.Types.ObjectId);
  assert.equal(String(filter.tournamentId), TOURNAMENT_ID);
});

test('a tournament id that cannot be one is refused', () => {
  for (const tournamentId of ['abc', ['a', 'b'], { $ne: null }]) {
    assert.deepEqual(buildRacesListFilter({ tournamentId }), { error: 'Invalid tournamentId' });
  }
  assert.deepEqual(buildRacesListFilter({ tournamentId: '' }), { filter: {} });
});

test('only the known statuses filter the list', () => {
  assert.deepEqual(buildRacesListFilter({ status: 'open' }).filter, { status: 'open' });
  assert.deepEqual(buildRacesListFilter({ status: 'other' }).filter, {});
});

test('a racetime.gg room address becomes its stored path', () => {
  for (const url of ['https://racetime.gg/cat/room-1/', 'cat/room-1', '///cat/room-1']) {
    assert.equal(buildRacesListFilter({ url }).filter.url, '/cat/room-1');
  }
  assert.deepEqual(buildRacesListFilter({ url: ['a'] }).filter, {});
});
