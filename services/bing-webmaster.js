// Bing Webmaster Tools, read with the API key of the account holding the site:
// what people searched to see the site in Bing, which pages were shown, and the
// sitemaps Bing was given. Its index also feeds DuckDuckGo, Yahoo and Ecosia.
// The key stays out of the repository (BING_WEBMASTER_API_KEY).

const axios = require('axios');

const API = 'https://ssl.bing.com/webmaster/api.svc/json';
const TIMEOUT = 10000;
// Bing refreshes these figures once a day at most
const TTL = 60 * 60 * 1000;

// The site as Bing knows it, with its trailing slash
function siteUrl() {
  if (process.env.BING_WEBMASTER_SITE) return process.env.BING_WEBMASTER_SITE;
  return `${new URL(process.env.SITE_URL || 'https://randomizer.games').origin}/`;
}

function hasKey() {
  return Boolean(process.env.BING_WEBMASTER_API_KEY);
}

async function api(method, params = {}) {
  const { data } = await axios.get(`${API}/${method}`, {
    params: { ...params, apikey: process.env.BING_WEBMASTER_API_KEY },
    timeout: TIMEOUT
  });
  return data?.d ?? null;
}

// The cheapest call telling whether the key still opens the site
async function ping() {
  const sites = await api('GetUserSites');
  if (!(sites || []).some(site => site.Url === siteUrl() && site.IsVerified)) throw new Error('site not verified');
}

// Bing dates as "/Date(1700000000000)/" or "/Date(1700000000000-0800)/"
function parseDate(value) {
  const match = /\/Date\((-?\d+)/.exec(String(value || ''));
  return match ? new Date(Number(match[1])) : null;
}

// Its days are UTC days, "2026-01-05"
function dayOf(date) {
  return date.toISOString().slice(0, 10);
}

// The last `days` days, today included
function period(days, now = new Date()) {
  return { startDate: dayOf(new Date(now.getTime() - (days - 1) * 86400000)), endDate: dayOf(now) };
}

const inPeriod = (range) => (row) => row.day && row.day >= range.startDate && row.day <= range.endDate;

// Clicks and impressions of each day, days without either left out
function dailyRows(rows, range) {
  const byDay = new Map();
  for (const row of rows || []) {
    const date = parseDate(row.Date);
    if (!date) continue;
    const day = dayOf(date);
    const entry = byDay.get(day) || byDay.set(day, { key: day, day, clicks: 0, impressions: 0 }).get(day);
    entry.clicks += row.Clicks || 0;
    entry.impressions += row.Impressions || 0;
  }
  return [...byDay.values()]
    .filter(inPeriod(range))
    .filter(row => row.clicks || row.impressions)
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(({ day, ...row }) => row);
}

/**
 * Bing gives each query (or page) week by week: the weeks touching the period are
 * added up, the position averaged over the impressions. Most shown first.
 */
function keyRows(rows, range, limit) {
  const weeks = inPeriod({ ...range, startDate: dayOf(new Date(Date.parse(range.startDate) - 6 * 86400000)) });
  const byKey = new Map();
  for (const row of rows || []) {
    const date = parseDate(row.Date);
    if (!date || !row.Query || !weeks({ day: dayOf(date) })) continue;
    const entry = byKey.get(row.Query) || byKey.set(row.Query, { key: row.Query, clicks: 0, impressions: 0, weighted: 0 }).get(row.Query);
    entry.clicks += row.Clicks || 0;
    entry.impressions += row.Impressions || 0;
    entry.weighted += (row.AvgImpressionPosition || 0) * (row.Impressions || 0);
  }
  return [...byKey.values()]
    .map(({ weighted, ...row }) => ({ ...row, position: row.impressions ? Math.round(10 * weighted / row.impressions) / 10 : null }))
    .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks || a.key.localeCompare(b.key))
    .slice(0, limit);
}

function totalOf(rows, positioned) {
  const clicks = rows.reduce((sum, row) => sum + row.clicks, 0);
  const impressions = rows.reduce((sum, row) => sum + row.impressions, 0);
  // The daily figures carry no position: the pages' one stands for the period
  const shown = positioned.filter(row => row.position !== null);
  const weight = shown.reduce((sum, row) => sum + row.impressions, 0);
  const position = weight ? Math.round(10 * shown.reduce((sum, row) => sum + row.position * row.impressions, 0) / weight) / 10 : null;
  return { clicks, impressions, position };
}

// The sitemaps Bing was given: pages found and when it last read them. An index
// counts its sitemaps, not their pages: the pages are those of the sitemaps it
// lists (`children`, one list per index, from GetFeedDetails)
function sitemapState(feeds, children = []) {
  const read = (feeds || []).map(feed => parseDate(feed.LastCrawled)).filter(date => date && date.getTime() > 0);
  const pages = (feed, i) => /index/i.test(feed.Type || '')
    ? (children[i] || []).filter(child => !/index/i.test(child.Type || '')).reduce((sum, child) => sum + Number(child.UrlCount || 0), 0)
    : Number(feed.UrlCount || 0);
  return {
    count: (feeds || []).length,
    urls: (feeds || []).reduce((sum, feed, i) => sum + pages(feed, i), 0),
    status: (feeds || []).map(feed => feed.Status).filter(Boolean)[0] || null,
    lastCrawled: read.length ? new Date(Math.max(...read)).toISOString() : null
  };
}

// Pages held in Bing's index and errors met while crawling, on the latest day given.
// null when Bing has none yet
function indexState(stats) {
  const latest = (stats || [])
    .map(row => ({ row, date: parseDate(row.Date) }))
    .filter(({ date }) => date)
    .sort((a, b) => b.date - a.date)[0];
  if (!latest) return null;
  return { day: dayOf(latest.date), pages: latest.row.InIndex || 0, errors: latest.row.CrawlErrors || 0 };
}

const cache = new Map();

/**
 * Bing over the last `days` days: totals, days, queries, pages, the sitemap
 * and the index.
 * { configured: false } without a key. Bing gives no breakdown by country.
 */
async function summarize(days, now = new Date()) {
  if (!hasKey()) return { configured: false };
  const hit = cache.get(days);
  if (hit && hit.expiresAt > now.getTime()) return hit.value;

  const range = period(days, now);
  const site = { siteUrl: siteUrl() };
  const [traffic, queries, pages, feeds, crawl] = await Promise.all([
    api('GetRankAndTrafficStats', site),
    api('GetQueryStats', site),
    api('GetPageStats', site),
    api('GetFeeds', site),
    // The other figures show without it
    api('GetCrawlStats', site).catch(() => null)
  ]);
  const children = await Promise.all((feeds || []).map(feed => /index/i.test(feed.Type || '')
    ? api('GetFeedDetails', { ...site, feedUrl: feed.Url }).catch(() => [])
    : []));
  const daily = dailyRows(traffic, range);
  const pageRows = keyRows(pages, range, 20);
  const value = {
    configured: true,
    site: siteUrl(),
    ...range,
    total: totalOf(daily, pageRows),
    daily,
    queries: keyRows(queries, range, 20),
    pages: pageRows,
    sitemap: sitemapState(feeds, children),
    index: indexState(crawl),
    fetchedAt: now
  };
  cache.set(days, { value, expiresAt: now.getTime() + TTL });
  return value;
}

module.exports = { hasKey, ping, summarize, siteUrl, parseDate, period, dailyRows, keyRows, totalOf, sitemapState, indexState };
