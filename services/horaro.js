/**
 * Horaro (https://horaro.net): schedules of speedrun marathons, with a public
 * API. A schedule lists its runs as rows of free-form columns ("Game",
 * "Player(s)", "Category"…) whose cells may hold Markdown links: the VOD on the
 * game, the runners' channels on their names. horaro.org is an archive whose
 * API is closed: horaro.net took over.
 *
 * When the API is down (5xx), the public pages take over: the event page lists
 * its schedules, and each schedule has a JSON export with the same rows.
 */

const axios = require('axios');

const SITE = 'https://horaro.net';
const API = `${SITE}/-/api/v1`;
const REQUEST_DELAY_MS = 300;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchData(url) {
  await sleep(REQUEST_DELAY_MS);
  const { data } = await axios.get(url, { timeout: 30000, headers: { 'User-Agent': 'RandomizerWebsite/1.0' } });
  return data;
}

async function get(path) {
  return (await fetchData(`${API}${path}`)).data;
}

function isServerError(error) {
  return error.response?.status >= 500;
}

/** Schedules of an event page: { slug, start }. Throws when it lists none: the page has changed. */
function parseEventPage(html, eventSlug) {
  const schedules = [];
  // One block a schedule: its link, then its start date
  for (const block of String(html).split('itemprop="subEvent"').slice(1)) {
    const link = block.match(/<a href="\/([^"/]+)\/([^"/]+)"/);
    const start = block.match(/itemprop="startDate"><time datetime="([^"]+)"/);
    if (link && link[1] === eventSlug && start) schedules.push({ slug: link[2], start: start[1] });
  }
  if (!schedules.length) throw new Error(`Horaro : aucun planning lu sur la page /${eventSlug}`);
  return schedules;
}

/** Schedules of an event: { id, slug, start }, without `id` when read from its page. `event`: { id, slug }, `id` being the API's. */
async function listSchedules(event) {
  try {
    return await get(`/events/${event.id}/schedules`);
  } catch (error) {
    if (!isServerError(error)) throw error;
    console.log(`   ⚠️  API Horaro en panne (${error.response.status}) : plannings lus sur les pages publiques`);
    return parseEventPage(await fetchData(`${SITE}/${event.slug}`), event.slug);
  }
}

/** A schedule of `listSchedules` with its `columns` and `items`: { scheduled_t, length_t, data[] } */
async function getSchedule(event, summary) {
  if (summary.id) {
    try {
      return await get(`/schedules/${summary.id}`);
    } catch (error) {
      if (!isServerError(error)) throw error;
    }
  }
  const { schedule } = await fetchData(`${SITE}/${event.slug}/${summary.slug}.json`);
  // An unreadable export must not pass for an empty schedule, whose runs would be removed
  if (!Array.isArray(schedule?.items) || !Array.isArray(schedule.columns)) throw new Error('export JSON Horaro illisible');
  return schedule;
}

/** "[Text](url)" → { text, url }; plain text → { text, url: null } */
function parseCell(cell) {
  const str = String(cell ?? '').trim();
  const m = str.match(/^\[([^\]]*)\]\(([^)\s]+)\)$/);
  return m ? { text: m[1].trim(), url: m[2] } : { text: str.replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1').trim(), url: null };
}

/** "[A](…), B vs. [C](…)" → ['A', 'B', 'C'] */
function parseNames(cell) {
  return String(cell ?? '')
    .replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1')
    .split(/\s*,\s*|\s+vs\.?\s+|\s+&\s+|\s+and\s+/i)
    .map(s => s.trim())
    .filter(Boolean);
}

/** Index of the first column whose name, "hidden:" aside, matches `re` (-1 when none) */
function columnIndex(columns, re) {
  return (columns || []).findIndex(c => re.test(String(c).replace(/^hidden:/, '').trim()));
}

module.exports = { listSchedules, getSchedule, parseEventPage, parseCell, parseNames, columnIndex };
