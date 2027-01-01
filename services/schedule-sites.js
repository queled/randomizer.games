/**
 * Mido's House (https://midos.house) — tournament scheduling — and
 * Hyrule Town Hall (https://hyruletownhall.com), its fork for other games'
 * tournaments. Both run the same code: same pages, same API.
 *
 * Players schedule their races there (Discord bot in the tournament's server)
 * and restreamers add their channel per language. Its GraphQL API has no
 * restream links nor start.gg set IDs (it serves the rooms and rounds of an
 * event's races), so the races page is read as HTML:
 * each row carries the start time (data-timestamp), the start.gg set link
 * and one link per restream, titled "<Language> restream".
 *
 * Tournaments store what these sites give in `midosHouse`, whose `site` says
 * which one (no `site`: Mido's House).
 */

const axios = require('axios');
const { removeTags } = require('../helpers/remove-tags');

const SITES = {
  midos: { key: 'midos', name: "Mido's House", baseUrl: 'https://midos.house' },
  hth: { key: 'hth', name: 'Hyrule Town Hall', baseUrl: 'https://hyruletownhall.com' }
};

// A race still listed as upcoming this long after its start time counts as played
const PLAYED_AFTER_MS = 12 * 3600 * 1000;

function siteOf(key) {
  const site = SITES[key || 'midos'];
  if (!site) throw new Error(`Unknown site: ${key} (${Object.keys(SITES).join(', ')})`);
  return site;
}

const clients = new Map();
function httpFor(key) {
  const site = siteOf(key);
  if (!clients.has(site.key)) {
    clients.set(site.key, axios.create({
      baseURL: site.baseUrl,
      timeout: 60000,
      headers: { 'User-Agent': 'RandomizerWebsite/1.0' }
    }));
  }
  return clients.get(site.key);
}

// Big race pages can be slow to build: one retry
async function getPage(url, siteKey) {
  const http = httpFor(siteKey);
  try {
    return (await http.get(url)).data;
  } catch (error) {
    await new Promise(resolve => setTimeout(resolve, 5000));
    return (await http.get(url)).data;
  }
}

const START_GG_SET_RE = /https:\/\/(?:www\.)?start\.gg\/(tournament\/[^/"]+\/event\/[^/"]+)\/set\/(\d+)/;

function decodeEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripTags(html) {
  return decodeEntities(removeTags(html)).trim();
}

function eventUrl(siteKey, series, event) {
  return `${siteOf(siteKey).baseUrl}/event/${series}/${event}`;
}

function eventLinks(html, siteKey) {
  const paths = new Set();
  for (const m of html.matchAll(/href="\/event\/([^/"]+)\/([^/"]+)"/g)) {
    paths.add(`${m[1]}/${m[2]}`);
  }
  return [...paths].map(p => {
    const [series, event] = p.split('/');
    return { site: siteOf(siteKey).key, series, event, url: eventUrl(siteKey, series, event) };
  });
}

// HTML of an event's page, or of one of its tabs ('teams', 'races')
async function getEventPage(series, event, tab = '', siteKey) {
  return String(await getPage(`/event/${encodeURIComponent(series)}/${encodeURIComponent(event)}${tab ? `/${tab}` : ''}`, siteKey));
}

// HTML of a player's public profile
async function getUserPage(userId, siteKey) {
  return String(await getPage(`/user/${encodeURIComponent(userId)}`, siteKey));
}

/**
 * Challonge brackets the event page links ("challonge.com/<slug>", subdomain kept)
 */
async function getEventBracketLinks(series, event, siteKey) {
  const html = await getEventPage(series, event, '', siteKey);
  const links = new Set();
  for (const m of html.matchAll(/href="https?:\/\/(?:www\.)?((?:[a-z0-9-]+\.)?challonge\.com)\/(?:[a-z]{2}(?:_[A-Z]{2})?\/)?([A-Za-z0-9_-]+)\/?"/g)) {
    if (m[1] !== 'assets.challonge.com') links.add(`${m[1].toLowerCase()}/${m[2]}`);
  }
  return [...links];
}

/**
 * Events listed on the home page (ongoing and upcoming), as "series/event" paths.
 */
async function listCurrentEvents(siteKey) {
  return eventLinks(await getPage('/', siteKey), siteKey);
}

/**
 * Finished events, for a one-off backfill of past restreams.
 */
async function listArchivedEvents(siteKey) {
  return eventLinks(await getPage('/archive', siteKey), siteKey);
}

/**
 * Games the site has a page for (their slug, the site's own), each with its events
 * (ongoing, upcoming and finished): [{ game, events }].
 */
async function listGames(siteKey) {
  const slugs = [...new Set([...String(await getPage('/', siteKey)).matchAll(/href="\/games\/([^/"#?]+)"/g)].map(m => m[1]))];
  const games = [];
  for (const game of slugs) {
    await new Promise(resolve => setTimeout(resolve, 300));
    games.push({ game, events: eventLinks(await getPage(`/games/${encodeURIComponent(game)}`, siteKey), siteKey) });
  }
  return games;
}

/**
 * One row of the races table → { startAt, round, entrants, startggSlug, startggSetId, roomUrl, restreams }
 */
function parseRaceRow(rowHtml) {
  const cells = [...rowHtml.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1]);
  if (cells.length < 2) return null;

  const ts = rowHtml.match(/data-timestamp="(\d+)"/);
  const startAt = ts ? new Date(Number(ts[1])) : null;

  const entrants = [...rowHtml.matchAll(/<bdi>([\s\S]*?)<\/bdi>/g)].map(m => stripTags(m[1])).filter(Boolean);

  let startggSlug = null;
  let startggSetId = null;
  let roomUrl = null;
  const restreams = [];
  for (const a of rowHtml.matchAll(/<a\b([^>]*)>/g)) {
    const attrs = a[1];
    const href = decodeEntities((attrs.match(/href="([^"]*)"/) || [])[1] || '');
    const title = decodeEntities((attrs.match(/title="([^"]*)"/) || [])[1] || '');
    const set = href.match(START_GG_SET_RE);
    if (set) {
      startggSlug = set[1];
      startggSetId = set[2];
    } else if (/^https:\/\/racetime\.gg\//.test(href)) {
      roomUrl = href;
    } else if (/restream$/i.test(title) && /^https?:\/\//.test(href)) {
      restreams.push({ language: title.replace(/\s*restream$/i, '').trim(), url: href });
    }
  }

  return {
    startAt,
    round: stripTags(cells[1]) || null,
    entrants,
    startggSlug,
    startggSetId,
    roomUrl,
    restreams
  };
}

function parseTable(html) {
  const races = [];
  for (const tbody of html.matchAll(/<tbody>([\s\S]*?)<\/tbody>/g)) {
    for (const row of tbody[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
      const race = parseRaceRow(row[1]);
      if (race) races.push(race);
    }
  }
  return races;
}

/**
 * Races of one event: { upcoming, past }. The page splits them with a "Past races"
 * heading, but a finished event has a single table without it.
 */
async function getEventRaces(series, event, siteKey) {
  const data = await getPage(`/event/${encodeURIComponent(series)}/${encodeURIComponent(event)}/races`, siteKey);
  const pastIdx = data.indexOf('<h2>Past races</h2>');
  const upcoming = [];
  const past = pastIdx >= 0 ? parseTable(data.slice(pastIdx)) : [];
  const playedBefore = Date.now() - PLAYED_AFTER_MS;
  for (const race of parseTable(pastIdx >= 0 ? data.slice(0, pastIdx) : data)) {
    if (race.startAt && race.startAt.getTime() < playedBefore) past.push(race);
    else upcoming.push(race);
  }
  return { upcoming, past };
}

/**
 * Query of the GraphQL API (races of an event with their rooms and rounds).
 * Returns `data`; throws on GraphQL errors.
 */
async function graphql(query, variables = {}, siteKey) {
  const { data } = await httpFor(siteKey).post('/api/v1/graphql', { query, variables });
  if (data?.errors?.length) throw new Error(data.errors.map(e => e.message).join('; '));
  return data?.data;
}

module.exports = { SITES, siteOf, eventUrl, getEventPage, getUserPage, getEventBracketLinks, listCurrentEvents, listArchivedEvents, listGames, getEventRaces, parseRaceRow, graphql };
