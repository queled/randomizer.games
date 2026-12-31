const test = require('node:test');
const assert = require('node:assert/strict');
const racetime = require('../services/racetime');
const { getGameCategories, knownRanking } = require('../services/racetime-leaderboards');

const game = (slug) => ({ integrations: { racetime: { gameSlug: slug } } });

test('whether a game has a leaderboard is known once racetime was asked', async (t) => {
  t.mock.method(racetime, 'getCategoryInfo', async (slug) => ({ name: slug, goals: ['Any%'] }));
  t.mock.method(racetime, 'getLeaderboard', async (slug) => ({
    leaderboards: [{ goal: 'Any%', num_ranked: slug === 'moon' ? 3 : 0, rankings: [] }]
  }));

  assert.equal(knownRanking(game('moon')), null);
  await getGameCategories(game('moon'));
  await getGameCategories(game('sun'));
  assert.equal(knownRanking(game('moon')), true);
  // Asked, with nobody ranked
  assert.equal(knownRanking(game('sun')), false);
  // Not on racetime.gg
  assert.equal(knownRanking({}), false);
});
