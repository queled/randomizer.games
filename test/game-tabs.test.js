const test = require('node:test');
const assert = require('node:assert/strict');
const { gameTabs } = require('../helpers/game-tabs');
const { visibleResources } = require('../helpers/game-resources');

const SITE = { url: 'https://example.com', name: 'Moon Randomizer' };
const TRACKER = { url: 'https://example.com/tracker', name: 'Tracker' };
const DISCORD = { url: 'https://discord.gg/moon', name: 'Discord', type: 'discord' };

const tabsOf = ({ resources = {}, ...rest } = {}) => gameTabs({
  game: {},
  resources: visibleResources(resources),
  stats: { totalRaces: 0, totalTournaments: 0 },
  racetimeSlugs: [],
  ranked: false,
  hasHistory: true,
  hasMarathonRuns: false,
  liveStreams: 0,
  ...rest
});

test('a game page opens on a filled tab and hides the empty ones', () => {
  const tabs = tabsOf({ resources: { officialSite: SITE, trackers: [TRACKER] } });
  assert.equal(tabs.open, 'resources');
  assert.equal(tabs.moreResources, true);
  assert.deepEqual(tabs.hidden.sort(), ['categories', 'community', 'leaderboards', 'stats', 'streams']);
});

test('resources with nothing but the main button come after the history', () => {
  const tabs = tabsOf({ resources: { officialSite: SITE } });
  assert.equal(tabs.open, 'history');
  assert.equal(tabs.moreResources, false);
  assert.ok(!tabs.hidden.includes('resources'));
  // A Discord server has its own tab
  const community = tabsOf({ resources: { officialSite: SITE, other: [DISCORD] } });
  assert.equal(community.moreResources, false);
  assert.ok(!community.hidden.includes('community'));
});

test('leaderboards come first, with the tab to open if they turn out empty', () => {
  const raced = { racetimeSlugs: ['moon'], stats: { totalRaces: 12, totalTournaments: 0 }, resources: { officialSite: SITE, trackers: [TRACKER] } };
  assert.equal(tabsOf({ ...raced, ranked: true }).open, 'leaderboards');
  // Not asked yet: a raced game most often has some
  assert.deepEqual([tabsOf({ ...raced, ranked: null }).open, tabsOf({ ...raced, ranked: null }).next], ['leaderboards', 'resources']);

  const unranked = tabsOf({ ...raced, ranked: false });
  assert.equal(unranked.open, 'resources');
  assert.ok(unranked.hidden.includes('leaderboards'));
  assert.ok(!unranked.hidden.includes('categories'));
});

test('a tab nobody knows about yet stays, a page always has one', () => {
  // Counts are not computed yet: the browser hides the tab if they are zero
  assert.ok(!tabsOf({ stats: null }).hidden.includes('stats'));
  const empty = tabsOf({ hasHistory: false });
  assert.equal(empty.open, 'resources');
  assert.ok(!empty.hidden.includes('resources'));
});

test('live streams and marathon runs fill the streams tab', () => {
  assert.ok(tabsOf().hidden.includes('streams'));
  assert.ok(!tabsOf({ liveStreams: 2 }).hidden.includes('streams'));
  assert.ok(!tabsOf({ hasMarathonRuns: true }).hidden.includes('streams'));
});
