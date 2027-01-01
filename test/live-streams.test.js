const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
process.env.TWITCH_CLIENT_ID = 'client';
process.env.TWITCH_CLIENT_SECRET = 'secret';
const { Game, MarathonRun } = require('../models');
const playersRoutes = require('../routes/players');

// One game of the site, streamed under two categories, and another one
const GAME = '7595';
const OTHER_GAME = '555';
const CHATTING = '999';
const sheets = [
  { id: 'sm', name: 'Base Game', integrations: { twitch: { categoryId: GAME }, racetime: { gameSlug: 'base' } } },
  { id: 'other', name: 'Other Game', integrations: { twitch: { categoryId: OTHER_GAME } } }
];
const runs = [{ source: 'gdq', gameSlug: 'sm', restreams: [{ url: 'https://www.twitch.tv/Restreamer' }] }];
const query = rows => ({ select: () => ({ lean: async () => rows }) });
Game.find = () => query(sheets);
MarathonRun.find = () => query(runs);
const racer = (twitch, count) => ({ twitch, lastRaceAt: new Date(), racesByGame: [{ gameId: 'other', count }] });
playersRoutes.getPlayersList = async () => ({ players: [racer('Regular', 30), racer('beginner', 2)] });

const stream = (user_login, game_id, title, viewer_count = 1) => ({
  id: `id-${user_login}`, user_login, user_name: user_login, game_id, game_name: `Category ${game_id}`, title, viewer_count, tags: []
});
const live = [
  stream('seeder', GAME, 'Randomizer night', 5),
  stream('relaxed', GAME, 'Relaxing'),
  stream('oldies', GAME, 'Randomizer [RERUN]', 500),
  // In a race: neither the title nor the category tell
  stream('racer', CHATTING, 'hi'),
  stream('neutral', GAME, 'hi'),
  // Done with the race, and now elsewhere
  stream('done', OTHER_GAME, 'Cozy evening'),
  stream('caster', GAME, 'Neutral vs Opponent'),
  stream('regular', OTHER_GAME, 'Race night'),
  stream('beginner', OTHER_GAME, 'Race night'),
  stream('host', OTHER_GAME, 'Archipelago with @guest and @faraway', 9),
  stream('guest', GAME, 'New year!'),
  stream('faraway', OTHER_GAME, 'Any% attempts'),
  stream('challenger', OTHER_GAME, 'Randomizer race vs @rival and @neighbour', 8),
  stream('rival', OTHER_GAME, 'New year!'),
  stream('neighbour', GAME, 'New year!'),
  stream('gamesdonequick', GAME, 'Charity marathon', 1000),
  stream('restreamer', OTHER_GAME, 'Charity marathon'),
  // Beyond the first page of its category
  ...Array.from({ length: 150 }, (_, i) => stream(`filler${i}`, OTHER_GAME, 'Cozy evening')),
  stream('last', OTHER_GAME, 'Randomizer', 0)
];
const entrant = (name, twitch_name, status) => ({ user: { name, twitch_name }, stream_live: true, status: { value: status } });
const racetime = {
  '/races/data': {
    races: [
      { status: { value: 'in_progress' }, category: { slug: 'base' }, data_url: '/base/room/data' },
      { status: { value: 'open' }, category: { slug: 'base' }, data_url: '/base/not-started/data' }
    ]
  },
  '/base/room/data': {
    entrants: [entrant('Racer', 'Racer', 'in_progress'), entrant('Neutral', 'neutral', 'in_progress'), entrant('Done', 'done', 'done'), entrant('Opponent', null, 'done')]
  }
};

const unlisted = new Set(); // live, but left out of the list of their category
function twitch(url) {
  if (url.pathname === '/helix/games') return { data: [] };
  const logins = url.searchParams.getAll('user_login');
  const category = url.searchParams.get('game_id');
  const start = Number(url.searchParams.get('after')) || 0;
  const wanted = live.filter(s => (logins.length ? logins.includes(s.user_login) : s.game_id === category && !unlisted.has(s.user_login)));
  return { data: wanted.slice(start, start + 100), pagination: { cursor: String(start + 100) } };
}
globalThis.fetch = async address => {
  const url = new URL(address);
  const answer = { 'id.twitch.tv': () => ({ access_token: 'token', expires_in: 3600 }), 'api.twitch.tv': () => twitch(url), 'racetime.gg': () => racetime[url.pathname] }[url.hostname]();
  return { ok: Boolean(answer), status: answer ? 200 : 404, headers: new Headers({ 'ratelimit-remaining': '800', 'ratelimit-limit': '800' }), json: async () => answer };
};

test('a pass does without the players of the site when they cannot be had', async () => {
  const { getPlayersList } = playersRoutes;
  playersRoutes.getPlayersList = async () => { throw new Error('no answer'); };
  const { streams } = await require('../routes/streams').getAllStreams();
  const logins = streams.map(({ userLogin }) => userLogin);
  assert.ok(logins.includes('seeder') && logins.includes('racer') && !logins.includes('regular'));

  playersRoutes.getPlayersList = getPlayersList;
  delete require.cache[require.resolve('../routes/streams')];
});

test('a pass finds the streams by their title, a race, a multiworld or a marathon', async () => {
  const { getAllStreams, cachedLiveStreams } = require('../routes/streams');
  const { streams } = await getAllStreams();
  const games = Object.fromEntries(streams.map(({ userLogin, gameId }) => [userLogin, gameId]));

  assert.deepEqual(games, {
    seeder: 'sm',
    oldies: 'sm',
    racer: 'sm',
    neutral: 'sm',
    caster: 'sm',
    regular: 'other',
    host: 'other',
    guest: 'sm',
    challenger: 'other',
    rival: 'other',
    gamesdonequick: 'sm',
    last: 'other'
  });
  assert.equal(streams[0].userLogin, 'gamesdonequick');
  assert.equal(streams[0].gameName, 'Base Game');
  // An old stream shown again comes last, and is not a live stream of its game
  assert.equal(streams.at(-1).userLogin, 'oldies');
  assert.equal(streams.at(-1).rerun, true);
  assert.equal(cachedLiveStreams('sm'), 6);
  assert.equal(cachedLiveStreams('unknown'), 0);
});

test('a stream left out of the list of its category stays, unless its title changes', async t => {
  process.env.CACHE_DIR = mkdtempSync(path.join(tmpdir(), 'streams-'));
  t.after(() => rmSync(process.env.CACHE_DIR, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['setInterval'] });
  delete require.cache[require.resolve('../routes/streams')];
  const { getAllStreams } = require('../routes/streams');
  const first = await getAllStreams();

  const seeder = live.find(s => s.user_login === 'seeder');
  const last = live.find(s => s.user_login === 'last');
  for (const { user_login } of [seeder, last]) unlisted.add(user_login);
  last.title = 'Cozy evening';
  t.mock.timers.tick(5 * 60 * 1000);
  let next = first;
  while (next === first) {
    await new Promise(resolve => setImmediate(resolve));
    next = await getAllStreams();
  }
  const logins = next.streams.map(({ userLogin }) => userLogin);
  assert.equal(logins.includes('seeder'), true);
  assert.equal(logins.includes('last'), false);
});
