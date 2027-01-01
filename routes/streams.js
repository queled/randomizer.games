const { readFileSync } = require('fs');
const express = require('express');
const { whenConnected } = require('../config/database');
const router = express.Router();
const { Game, MarathonRun } = require('../models');
const { isSafeImageContentType } = require('../middleware/security');
const { cachePath, writeCacheFile } = require('../helpers/cache-files');
const { staleCache } = require('../helpers/stale-cache');
const { titleNamesRace } = require('../helpers/restream-titles');
const { gameGoalFilters, isGoalAllowed } = require('../helpers/racetime-goals');
const { getExplicitRacetimeSlugs } = require('../helpers/game-matching');
const { gameLabel } = require('../helpers/game-label');
const { isRandomizerStream, isRerun, isOriginalGame, isMultiworld, channelsNamed } = require('../helpers/stream-detection');
const { categoriesOfGames, remainingCategories, gameOfStream, namesToFind, drawsSomething } = require('../helpers/twitch-categories');
const playersRoutes = require('./players');

// What the passes leave, kept on disk too
const cache = {
  data: {},
  expires: {}
};

// Time between two passes over Twitch (see refreshStreams)
const PASS_INTERVAL = 5 * 60 * 1000;
// What a pass leaves lasts until the next pass replaces it, even when that one has to
// wait for Twitch
const RESULT_TTL = PASS_INTERVAL + 2 * 60 * 1000;

// maxStale: how long an expired entry may still be given
function getCached(key, maxStale = 0) {
  if (cache.data[key] && cache.expires[key] + maxStale > Date.now()) {
    return cache.data[key];
  }
  return null;
}

function setCache(key, data, ttl) {
  cache.data[key] = data;
  cache.expires[key] = Date.now() + ttl;
}

// Twitch API configuration
const TWITCH_CLIENT_ID = process.env.TWITCH_CLIENT_ID;
const TWITCH_CLIENT_SECRET = process.env.TWITCH_CLIENT_SECRET;

// Twitch and racetime.gg answer within a second or so: a page does not wait
// for a request left hanging
const REQUEST_TIMEOUT_MS = 10 * 1000;

let twitchAccessToken = null;
let twitchTokenExpires = 0;
let twitchTokenInFlight = null;

// Concurrent callers share a single token request
function getTwitchToken() {
  if (twitchAccessToken && twitchTokenExpires > Date.now()) {
    return Promise.resolve(twitchAccessToken);
  }
  if (!twitchTokenInFlight) {
    twitchTokenInFlight = requestTwitchToken().finally(() => {
      twitchTokenInFlight = null;
    });
  }
  return twitchTokenInFlight;
}

async function requestTwitchToken() {
  if (!TWITCH_CLIENT_ID || !TWITCH_CLIENT_SECRET) {
    return null;
  }

  try {
    const response = await fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: TWITCH_CLIENT_ID,
        client_secret: TWITCH_CLIENT_SECRET,
        grant_type: 'client_credentials'
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    if (!response.ok) {
      console.error('Failed to get Twitch token:', response.status);
      return null;
    }

    const data = await response.json();
    twitchAccessToken = data.access_token;
    twitchTokenExpires = Date.now() + (data.expires_in * 1000) - 60000; // Refresh 1 minute early
    return twitchAccessToken;
  } catch (error) {
    console.error('Error getting Twitch token:', error);
    return null;
  }
}

function twitchHeaders(token) {
  return {
    'Client-ID': TWITCH_CLIENT_ID,
    'Authorization': `Bearer ${token}`
  };
}

// Twitch allows a bucket of requests (800) refilled over a minute and answers
// 429 beyond; refusals used to be treated as "no streams" and cached for 5
// minutes. Requests now follow the remaining quota Twitch reports: once it
// runs low they are spaced at the refill rate instead of being refused.
const twitchBucket = { tokens: null, limit: 800, updatedAt: 0 };
const TWITCH_MAX_RETRIES = 3;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Requests Twitch would still accept now (all of them until its first answer). */
function twitchRequestsLeft() {
  if (twitchBucket.tokens === null) return twitchBucket.limit;
  const refilled = (Date.now() - twitchBucket.updatedAt) * twitchBucket.limit / 60000;
  return Math.min(twitchBucket.limit, twitchBucket.tokens + refilled);
}

async function takeTwitchRequestSlot() {
  for (;;) {
    if (twitchBucket.tokens === null) return; // quota unknown until the first answer
    const tokens = twitchRequestsLeft();
    if (tokens >= 1) {
      twitchBucket.tokens = tokens - 1;
      twitchBucket.updatedAt = Date.now();
      return;
    }
    await sleep(Math.ceil((1 - tokens) * 60000 / twitchBucket.limit));
  }
}

function recordTwitchQuota(response) {
  const remaining = Number(response.headers.get('ratelimit-remaining'));
  const limit = Number(response.headers.get('ratelimit-limit'));
  if (Number.isFinite(limit) && limit > 0) twitchBucket.limit = limit;
  if (!Number.isFinite(remaining)) return;
  const now = Date.now();
  const local = twitchBucket.tokens === null
    ? Infinity
    : twitchBucket.tokens + (now - twitchBucket.updatedAt) * twitchBucket.limit / 60000;
  // Keep the more cautious of our estimate and Twitch's figure
  twitchBucket.tokens = Math.min(local, remaining);
  twitchBucket.updatedAt = now;
}

async function twitchFetch(url, token, options = {}) {
  let response;
  let renewed = false;
  for (let attempt = 0; attempt <= TWITCH_MAX_RETRIES; attempt++) {
    await takeTwitchRequestSlot();
    response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...options, headers: twitchHeaders(token) });
    recordTwitchQuota(response);
    // Twitch can revoke a token before it expires: without a new one, every
    // request would be refused until the server restarts
    if (response.status === 401 && !renewed) {
      renewed = true;
      if (twitchAccessToken === token) {
        twitchAccessToken = null;
        twitchTokenExpires = 0;
      }
      token = await getTwitchToken();
      if (!token) return response;
      continue;
    }
    if (response.status !== 429 || attempt === TWITCH_MAX_RETRIES) return response;
    twitchBucket.tokens = 0;
    twitchBucket.updatedAt = Date.now();
  }
  return response;
}

/** What Twitch answers to a request, null when it refuses or fails. */
async function askTwitch(path, params) {
  const token = await getTwitchToken();
  if (!token) return null;
  try {
    const response = await twitchFetch(`https://api.twitch.tv/helix/${path}?${new URLSearchParams(params)}`, token);
    return response.ok ? await response.json() : null;
  } catch (error) {
    console.warn('Twitch request failed (%s):', path, error?.message || error);
    return null;
  }
}

// Category ids by name, for the games whose sheet has none
const categoryIds = new Map();
const unknownNames = new Map(); // name Twitch does not know → when to ask again
const UNKNOWN_NAME_TTL = 6 * 60 * 60 * 1000;

async function findCategoryIds(names) {
  const unresolved = () => [...new Set(names)].filter(name => !categoryIds.has(name) && !(unknownNames.get(name) > Date.now()));
  const left = unresolved();
  while (left.length) {
    const answer = await askTwitch('games', left.splice(0, 100).map(name => ['name', name]));
    for (const { id, name } of answer?.data || []) {
      names.filter(asked => asked.toLowerCase() === name.toLowerCase()).forEach(asked => categoryIds.set(asked, id));
    }
  }
  // A game Twitch lists under another title is only found when asked for alone
  for (const name of unresolved()) {
    const answer = await askTwitch('games', { name });
    if (answer?.data?.length) categoryIds.set(name, answer.data[0].id);
    else if (answer) unknownNames.set(name, Date.now() + UNKNOWN_NAME_TTL);
  }
  return categoryIds;
}

// 2,000 streams: the biggest categories have more, with hardly a viewer
const MAX_CATEGORY_PAGES = 20;

/** The live streams of a category, most watched first. */
async function streamsOfCategory(categoryId) {
  const streams = [];
  let after;
  for (let page = 0; page < MAX_CATEGORY_PAGES; page++) {
    const answer = await askTwitch('streams', { game_id: categoryId, first: 100, ...(after && { after }) });
    streams.push(...(answer?.data || []));
    after = answer?.pagination?.cursor;
    // Twitch leaves some streams out of a full page, and gives a cursor after the last one
    if (!after || answer.data.length < 80) break;
  }
  return streams;
}

/** The streams of those of these channels (logins) that are live. */
async function streamsOfChannels(logins) {
  const left = [...new Set(logins)].filter(login => /^\w{1,25}$/.test(login));
  const streams = [];
  while (left.length) {
    const answer = await askTwitch('streams', [['first', 100], ...left.splice(0, 100).map(login => ['user_login', login])]);
    streams.push(...(answer?.data || []));
  }
  return streams;
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const list = Array.isArray(items) ? items : [];
  const limit = Math.max(1, Number(concurrency) || 1);
  const results = new Array(list.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < list.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(list[currentIndex], currentIndex);
    }
  }

  const workers = Array.from({ length: Math.min(limit, list.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

const RACETIME_HOST_URL = 'https://racetime.gg';

async function askRacetime(path) {
  try {
    const response = await fetch(`${RACETIME_HOST_URL}${path}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    return response.ok ? await response.json() : null;
  } catch (error) {
    console.warn('racetime.gg request failed (%s):', path, error?.message || error);
    return null;
  }
}

/**
 * The races in progress of the games' randomizers: [{ gameId, players }], a player being
 * { login, names, live: the channel is, playing: not done yet }.
 */
async function racesInProgress(sheets) {
  const gamesOfSlug = new Map();
  for (const sheet of sheets) {
    const goals = gameGoalFilters(sheet.integrations?.racetime);
    for (const slug of getExplicitRacetimeSlugs(sheet)) {
      gamesOfSlug.set(slug, [...(gamesOfSlug.get(slug) || []), { id: sheet.id, goals }]);
    }
  }
  const races = ((await askRacetime('/races/data'))?.races || []).flatMap(race => {
    const slug = race.category?.slug;
    const game = (gamesOfSlug.get(slug) || []).find(({ goals }) => isGoalAllowed(goals, slug, race.goal));
    return game && race.status?.value === 'in_progress' ? [{ gameId: game.id, path: race.data_url }] : [];
  });
  return mapWithConcurrency(races, 4, async ({ gameId, path }) => {
    const entrants = (await askRacetime(path))?.entrants || [];
    return {
      gameId,
      players: entrants.filter(entrant => entrant.user).map(({ user, status, stream_live: live }) => ({
        login: String(user.twitch_name || '').toLowerCase(),
        names: [user.name, user.twitch_name].filter(Boolean),
        live: Boolean(live),
        playing: status?.value === 'in_progress'
      }))
    };
  });
}

const HOUR_MS = 60 * 60 * 1000;
const REGULAR_MIN_RACES = 10;
const REGULAR_LAST_RACE = 365 * 24 * HOUR_MS;

// Map of Twitch login → ids of the games whose randomizer this player races regularly
const regularRacers = staleCache('the regular racers', async () => {
  const { players } = await playersRoutes.getPlayersList();
  return new Map(players
    .filter(player => player.twitch && player.lastRaceAt > Date.now() - REGULAR_LAST_RACE)
    .map(player => [player.twitch.toLowerCase(), player.racesByGame.filter(game => game.count >= REGULAR_MIN_RACES).map(game => game.gameId)]));
}, 6 * HOUR_MS);

// The channels of the marathons whose schedules are imported (MarathonRun)
const MARATHON_CHANNELS = { gdq: ['gamesdonequick'], esa: ['esamarathon', 'esamarathon2'] };

/** The randomizer runs a marathon may be showing now, hours late or early: [{ gameId, channels }] */
async function marathonRunsNow() {
  const runs = await MarathonRun.find({
    gameSlug: { $ne: null },
    startedAt: { $gt: new Date(Date.now() - 6 * HOUR_MS), $lt: new Date(Date.now() + 2 * HOUR_MS) }
  }).select('source gameSlug restreams.url').lean();
  return runs.map(run => ({
    gameId: run.gameSlug,
    channels: [
      ...(MARATHON_CHANNELS[run.source] || []),
      ...(run.restreams || []).map(({ url }) => String(url).match(/twitch\.tv\/(\w+)\/?$/)?.[1]?.toLowerCase()).filter(Boolean)
    ]
  }));
}

// Every game as a pass needs it. Plain objects: made into Mongoose documents, all these
// games block the site for more than a second
const loadGamesOfPass = () => Game.find({ enabled: { $ne: false } })
  .select('id name official.name randomizer.displayName randomizer.shortName integrations.twitch integrations.racetime')
  .lean();

/** The categories a pass reads, by id, what remains besides them, and the label of each game. */
async function loadCategories() {
  const sheets = await loadGamesOfPass();
  const categories = categoriesOfGames(sheets, await findCategoryIds(namesToFind(sheets)));
  return {
    sheets,
    labels: new Map(sheets.map(sheet => [sheet.id, gameLabel(sheet)])),
    categories: new Map(categories.map(category => [category.id, category])),
    remaining: remainingCategories(sheets)
  };
}

/** The game (its id, or null) of a stream whose title and tags tell of a randomizer, undefined when they do not. */
function randomizerOf(stream, { categories, remaining }) {
  const category = categories.get(stream.game_id);
  const plays = category
    ? category.all || isRandomizerStream(stream, category.rules)
    : !drawsSomething(stream.game_name) && isRandomizerStream(stream, remaining.rules);
  return plays ? gameOfStream(stream.title, category || remaining) : undefined;
}

/** Every live randomizer stream, as the pages get them. */
async function buildAllStreams() {
  if (!await getTwitchToken()) return { streams: [], total: 0, message: 'Twitch API not configured' };

  const context = await loadCategories();
  const { sheets, labels, categories } = context;
  const isCategoryOf = (categoryId, gameId) => Boolean(categories.get(categoryId)?.games.some(game => game.id === gameId));

  const found = new Map(); // by Twitch id: the first source to find a stream tells its game
  const add = (stream, gameId) => {
    if (!found.has(stream.id)) found.set(stream.id, { stream, gameId });
  };

  // The players of the races in progress, whose titles do not always tell
  const [races, regulars] = await Promise.all([
    racesInProgress(sheets),
    regularRacers.get().catch(error => {
      console.warn('Streams listed without the regular racers:', error?.message || error);
      return new Map();
    })
  ]);
  const racers = new Map(races.flatMap(race => race.players.filter(player => player.live).map(player => [player.login, { ...player, race }])));
  const racesOfCategory = new Map();
  for (const stream of await streamsOfChannels([...racers.keys()])) {
    const { race, playing } = racers.get(stream.user_login);
    // Once done with the race, they may play something else
    if (!playing && !isCategoryOf(stream.game_id, race.gameId)) continue;
    add(stream, race.gameId);
    if (!racesOfCategory.has(stream.game_id)) racesOfCategory.set(stream.game_id, new Set());
    racesOfCategory.get(stream.game_id).add(race);
  }

  const addRandomizer = stream => {
    const gameId = randomizerOf(stream, context);
    if (gameId !== undefined) return add(stream, gameId);
    const category = categories.get(stream.game_id);
    if (!category) return;
    // A restream names the players of its race more often than the randomizer
    const race = [...(racesOfCategory.get(category.id) || [])].find(({ players }) => titleNamesRace(stream.title, players.map(player => player.names)));
    if (race) return add(stream, race.gameId);
    // One sign is enough from those who race the randomizer
    const raced = regulars.get(stream.user_login)?.find(id => category.gameIds.includes(id));
    if (raced && isRandomizerStream(stream, { ...category.rules, signsNeeded: 1 })) add(stream, raced);
  };
  await mapWithConcurrency([...categories.values()], 8, async category => (await streamsOfCategory(category.id)).forEach(addRandomizer));

  // Twitch leaves one stream in twenty out of the list of a category, never the same ones:
  // the channels already known are asked for too
  const known = [
    ...(getCached(ALL_STREAMS_KEY, ALL_STREAMS_MAX_STALE)?.streams || []).map(stream => stream.userLogin),
    ...(getCached(DISCOVERED_KEY, DISCOVERY_INTERVAL) || [])
  ];
  const listed = new Set([...found.values()].map(({ stream }) => stream.user_login));
  (await streamsOfChannels(known.filter(login => !listed.has(login)))).forEach(addRandomizer);

  // The channels a title names play along, unless their own title tells otherwise: the same
  // game, or any other in a multiworld
  const naming = new Map(); // by login
  for (const { stream, gameId } of found.values()) {
    if (isRerun(stream.title)) continue;
    const multiworld = categories.get(stream.game_id)?.all || isMultiworld(stream.title);
    for (const login of channelsNamed(stream.title)) naming.set(login, [...(naming.get(login) || []), { gameId, multiworld }]);
  }
  for (const stream of await streamsOfChannels([...naming.keys()])) {
    const category = categories.get(stream.game_id);
    if (!category || isOriginalGame(stream.title) || isRerun(stream.title)) continue;
    const named = naming.get(stream.user_login);
    const sameGame = named.find(({ gameId }) => category.gameIds.includes(gameId));
    if (sameGame) add(stream, sameGame.gameId);
    else if (named.some(({ multiworld }) => multiworld)) add(stream, gameOfStream(stream.title, category));
  }

  // A marathon's channel takes the category of each run, and seldom names it in its title
  const runs = await marathonRunsNow();
  for (const stream of await streamsOfChannels(runs.flatMap(run => run.channels))) {
    const run = runs.find(({ gameId, channels }) => channels.includes(stream.user_login) && isCategoryOf(stream.game_id, gameId));
    if (run) add(stream, run.gameId);
  }

  const streams = [...found.values()].map(({ stream, gameId }) => ({
    platform: 'twitch',
    id: stream.id,
    userName: stream.user_name,
    userLogin: stream.user_login,
    title: stream.title,
    viewerCount: stream.viewer_count,
    thumbnailUrl: stream.thumbnail_url?.replace('{width}', '320').replace('{height}', '180'),
    // The site's name rather than Twitch's, which follows the styling of each publisher
    gameName: labels.get(gameId) || categories.get(stream.game_id)?.name || stream.game_name,
    gameId,
    tags: stream.tags || [],
    url: `https://twitch.tv/${stream.user_login}`,
    startedAt: stream.started_at,
    ...(isRerun(stream.title) && { rerun: true })
  }));
  // Most watched first, old streams shown again last
  streams.sort((a, b) => Boolean(a.rerun) - Boolean(b.rerun) || (b.viewerCount || 0) - (a.viewerCount || 0));
  return { streams, total: streams.length, fetchedAt: new Date().toISOString() };
}

// The channels found by the last look at all of Twitch: it sees the randomizers outside the
// categories of a pass (games without a sheet, events, art…) and those Twitch leaves out of
// them. The passes follow these channels, as long as their title tells of a randomizer
const DISCOVERED_KEY = 'streams:discovered';
const DISCOVERY_INTERVAL = 30 * 60 * 1000;
const MAX_DISCOVERY_PAGES = 1500;
// Left to the passes and to the other jobs, which use the same quota
const RESERVED_REQUESTS = 400;
let nextDiscovery = 0;

/** Goes through every live stream of Twitch, some 900 requests made when nothing else needs them. */
async function discoverStreams() {
  const context = await loadCategories();
  const logins = new Set();
  let after;
  for (let page = 0; page < MAX_DISCOVERY_PAGES; page++) {
    while (twitchRequestsLeft() < RESERVED_REQUESTS) await sleep(1000);
    const params = { first: 100, ...(after && { after }) };
    const answer = await askTwitch('streams', params) || await askTwitch('streams', params);
    if (!answer) return; // the channels already known stay
    for (const stream of answer.data) {
      if (randomizerOf(stream, context) !== undefined) logins.add(stream.user_login);
    }
    after = answer.pagination?.cursor;
    if (!after) break;
  }
  setCache(DISCOVERED_KEY, [...logins], DISCOVERY_INTERVAL);
}

// Building the list queries Twitch for every game and takes up to a minute: refreshStreams
// keeps it fresh so no page waits for it, and an expired list is still served (up to
// ALL_STREAMS_MAX_STALE).
const ALL_STREAMS_KEY = 'streams:all';
const ALL_STREAMS_MAX_STALE = 15 * 60 * 1000;
let allStreamsInFlight = null;

function refreshAllStreams() {
  if (!allStreamsInFlight) {
    allStreamsInFlight = buildAllStreams()
      .then(result => {
        // Empty: Twitch did not answer. The last list stays, as long as it may be served
        if (result.streams.length || !getCached(ALL_STREAMS_KEY, ALL_STREAMS_MAX_STALE)) {
          setCache(ALL_STREAMS_KEY, result, RESULT_TTL);
        }
        return result;
      })
      .finally(() => {
        allStreamsInFlight = null;
      });
  }
  return allStreamsInFlight;
}

// The results of the last pass are kept on disk: after a restart (each deployment) the
// pages show them at once, instead of waiting for Twitch to be asked about every game
const SNAPSHOT_FILE = 'streams.json';
const SNAPSHOT_MAX_AGE = 20 * 60 * 1000;
const SNAPSHOT_TTL = 3 * 60 * 1000; // long enough for the first pass

async function saveStreams() {
  const entries = Object.fromEntries(Object.entries(cache.data)
    .filter(([key]) => key.startsWith('streams:') && cache.expires[key] > Date.now()));
  await writeCacheFile(cachePath(SNAPSHOT_FILE), JSON.stringify({ savedAt: Date.now(), entries }));
}

function restoreStreams() {
  try {
    const { savedAt, entries } = JSON.parse(readFileSync(cachePath(SNAPSHOT_FILE), 'utf8'));
    if (Date.now() - savedAt > SNAPSHOT_MAX_AGE) return;
    for (const [key, data] of Object.entries(entries)) setCache(key, data, SNAPSHOT_TTL);
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('The last streams could not be restored:', error.message);
  }
}

// One pass over Twitch and racetime.gg, then now and then a look at the rest of Twitch (on
// the production server only: a local one shares its quota)
let passRunning = false;

async function refreshStreams() {
  if (passRunning) return;
  passRunning = true;
  try {
    const { streams } = await refreshAllStreams();
    if (!streams.length) return;
    await saveStreams();
    if (process.env.NODE_ENV === 'production' && Date.now() > nextDiscovery) {
      nextDiscovery = Infinity; // one at a time
      discoverStreams()
        .catch(error => console.warn('Search for streams on the rest of Twitch failed:', error?.message || error))
        .finally(() => { nextDiscovery = Date.now() + DISCOVERY_INTERVAL; });
    }
  } catch (error) {
    console.warn('Refresh of the streams failed:', error?.message || error);
  } finally {
    passRunning = false;
  }
}

whenConnected(() => {
  restoreStreams();
  setTimeout(refreshStreams, 2500);
});
setInterval(refreshStreams, PASS_INTERVAL).unref();

// Every live randomizer stream: the last list, else a fresh build
// ({ wait: false }: no list yet gives none, rather than waiting for the build)
async function getAllStreams({ wait = true } = {}) {
  const last = getCached(ALL_STREAMS_KEY, ALL_STREAMS_MAX_STALE);
  if (last) return last;

  const build = refreshAllStreams();
  if (wait) return build;
  build.catch(err => {
    console.warn('Refresh /api/streams failed:', err?.message || err);
  });
  return { streams: [] };
}

router.get('/', async (req, res, next) => {
  try {
    // ?limit=4: only the most watched streams (the home page shows four)
    const limit = parseInt(req.query.limit, 10);
    const data = await getAllStreams();
    res.json(limit > 0 && Array.isArray(data.streams)
      ? { ...data, streams: data.streams.slice(0, limit) }
      : data);
  } catch (error) {
    next(error);
  }
});

/** Live streams and viewers of each game that has some. */
function statsByGame(streams) {
  const stats = {};
  for (const { gameId, viewerCount, rerun } of streams) {
    if (!gameId || rerun) continue;
    stats[gameId] ??= { streamers: 0, viewers: 0 };
    stats[gameId].streamers += 1;
    stats[gameId].viewers += viewerCount || 0;
  }
  return stats;
}

router.get('/stats/by-game', async (req, res, next) => {
  try {
    const { streams, fetchedAt } = await getAllStreams();
    res.json({ stats: statsByGame(streams), fetchedAt });
  } catch (error) {
    next(error);
  }
});

// Live streams of a game
router.get('/:gameId', async (req, res, next) => {
  try {
    const gameId = req.params.gameId.toLowerCase();
    const list = await getAllStreams();
    const streams = list.streams.filter(stream => stream.gameId === gameId);
    res.json({ gameId, streams, total: streams.length, fetchedAt: list.fetchedAt });
  } catch (error) {
    next(error);
  }
});

const TWITCH_AVATAR_MAX_BYTES = 2 * 1024 * 1024;

// Profile pictures are served by Twitch's CDN only
function isTwitchCdnUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'static-cdn.jtvnw.net';
  } catch (e) {
    return false;
  }
}

/** The bytes of a Twitch channel's picture, null when it has none. Throws when it cannot be had. */
async function fetchTwitchAvatar(login) {
  const token = await getTwitchToken();
  if (!token) throw new Error('Twitch API not configured');
  const response = await twitchFetch(`https://api.twitch.tv/helix/users?login=${encodeURIComponent(login)}`, token);
  if (!response.ok) throw new Error(`Twitch answered ${response.status}`);
  const url = (await response.json())?.data?.[0]?.profile_image_url;
  if (!isTwitchCdnUrl(url)) return null;

  const image = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!image.ok) throw new Error(`The Twitch CDN answered ${image.status}`);
  if (!isSafeImageContentType(image.headers.get('content-type'))
    || Number(image.headers.get('content-length')) > TWITCH_AVATAR_MAX_BYTES) return null;
  const bytes = Buffer.from(await image.arrayBuffer());
  return bytes.length <= TWITCH_AVATAR_MAX_BYTES ? bytes : null;
}

// Former address of the Twitch avatars, still held by some browsers and pages
router.get('/twitch-avatar/:username', (req, res) => {
  res.redirect(302, `/api/avatar?twitch=${encodeURIComponent(req.params.username)}`);
});

module.exports = router;
module.exports.getAllStreams = getAllStreams;
module.exports.fetchTwitchAvatar = fetchTwitchAvatar;
// Live streams of a game as last counted, 0 when not counted yet (pages must not wait for Twitch)
module.exports.cachedLiveStreams = (gameId) => statsByGame(getCached(ALL_STREAMS_KEY, ALL_STREAMS_MAX_STALE)?.streams || [])[gameId]?.streamers || 0;
