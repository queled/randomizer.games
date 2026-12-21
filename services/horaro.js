/**
 * Horaro (https://horaro.net): schedules of speedrun marathons, with a public
 * API. A schedule lists its runs as rows of free-form columns ("Game",
 * "Player(s)", "Category"…) whose cells may hold Markdown links: the VOD on the
 * game, the runners' channels on their names. horaro.org is an archive whose
 * API is closed: horaro.net took over.
 */

const axios = require('axios');

const API = 'https://horaro.net/-/api/v1';
const REQUEST_DELAY_MS = 300;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function get(path) {
  await sleep(REQUEST_DELAY_MS);
  const { data } = await axios.get(`${API}${path}`, { timeout: 30000, headers: { 'User-Agent': 'RandomizerWebsite/1.0' } });
  return data.data;
}

/** Schedules of an event: { id, slug, name, start }. `eventId` is the API id, not the slug. */
async function listSchedules(eventId) {
  return get(`/events/${eventId}/schedules`);
}

/** A schedule with its `columns` and `items`: { scheduled_t, length_t, data[] } */
async function getSchedule(scheduleId) {
  return get(`/schedules/${scheduleId}`);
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

module.exports = { listSchedules, getSchedule, parseCell, parseNames, columnIndex };
