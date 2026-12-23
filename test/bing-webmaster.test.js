const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDate, period, dailyRows, keyRows, totalOf, sitemapState, indexState, siteUrl } = require('../services/bing-webmaster');
const { BING_REFERRER, GOOGLE_REFERRER } = require('../services/crawl-log');

const at = (iso) => `/Date(${Date.parse(iso)})/`;

test('Bing dates are read with or without a time zone, never-read ones stay old', () => {
  assert.equal(parseDate('/Date(1700000000000)/').toISOString(), '2023-11-14T22:13:20.000Z');
  assert.equal(parseDate('/Date(1700000000000-0800)/').toISOString(), '2023-11-14T22:13:20.000Z');
  assert.equal(parseDate('not a date'), null);
  assert.ok(parseDate('/Date(-11644473600000)/').getTime() < 0);
});

test('the period counts the days asked, in UTC days', () => {
  assert.deepEqual(period(7, new Date('2025-03-10T03:00:00Z')), { startDate: '2025-03-04', endDate: '2025-03-10' });
});

test('days keep the period, in order, without empty days', () => {
  const range = { startDate: '2025-03-04', endDate: '2025-03-10' };
  const rows = [
    { Date: at('2025-03-06T00:00:00Z'), Clicks: 1, Impressions: 12 },
    { Date: at('2025-03-05T00:00:00Z'), Clicks: 0, Impressions: 0 },
    { Date: at('2025-03-04T00:00:00Z'), Clicks: 0, Impressions: 3 },
    { Date: at('2025-03-01T00:00:00Z'), Clicks: 4, Impressions: 40 }
  ];
  assert.deepEqual(dailyRows(rows, range), [
    { key: '2025-03-04', clicks: 0, impressions: 3 },
    { key: '2025-03-06', clicks: 1, impressions: 12 }
  ]);
  assert.deepEqual(dailyRows(null, range), []);
});

test('weekly rows add up per query, with the week touching the start and the position weighted', () => {
  const range = { startDate: '2025-03-04', endDate: '2025-03-10' };
  const rows = [
    { Query: 'some words', Date: at('2025-02-28T00:00:00Z'), Clicks: 1, Impressions: 10, AvgImpressionPosition: 2 },
    { Query: 'some words', Date: at('2025-03-07T00:00:00Z'), Clicks: 0, Impressions: 30, AvgImpressionPosition: 6 },
    { Query: 'other words', Date: at('2025-03-07T00:00:00Z'), Clicks: 2, Impressions: 5, AvgImpressionPosition: 9 },
    { Query: 'too old', Date: at('2025-02-20T00:00:00Z'), Clicks: 9, Impressions: 90, AvgImpressionPosition: 1 }
  ];
  assert.deepEqual(keyRows(rows, range, 20), [
    { key: 'some words', clicks: 1, impressions: 40, position: 5 },
    { key: 'other words', clicks: 2, impressions: 5, position: 9 }
  ]);
  assert.equal(keyRows(rows, range, 1).length, 1);
});

test('the total adds the days and takes its position from the pages', () => {
  const daily = [{ clicks: 1, impressions: 10 }, { clicks: 0, impressions: 30 }];
  const pages = [{ impressions: 30, position: 2 }, { impressions: 10, position: 10 }, { impressions: 0, position: null }];
  assert.deepEqual(totalOf(daily, pages), { clicks: 1, impressions: 40, position: 4 });
  assert.deepEqual(totalOf([], []), { clicks: 0, impressions: 0, position: null });
});

test('a sitemap never read has no reading date, an index counts the pages of its sitemaps', () => {
  assert.deepEqual(sitemapState([{ UrlCount: 0, Status: 'Pending', LastCrawled: '/Date(-11644473600000)/' }]), { count: 1, urls: 0, status: 'Pending', lastCrawled: null });
  assert.deepEqual(sitemapState([{ UrlCount: 120, Status: 'Success', LastCrawled: at('2025-03-04T10:00:00Z') }]), { count: 1, urls: 120, status: 'Success', lastCrawled: '2025-03-04T10:00:00.000Z' });
  const index = { Type: 'Sitemap Index', UrlCount: 2, Status: 'Success', LastCrawled: at('2025-03-04T10:00:00Z') };
  const listed = [{ Type: 'Sitemap Index', UrlCount: 150 }, { Type: 'Sitemap', UrlCount: 100 }, { Type: 'Sitemap', UrlCount: 50 }];
  assert.equal(sitemapState([index], [listed]).urls, 150);
  assert.equal(sitemapState([index]).urls, 0);
  assert.deepEqual(sitemapState(null), { count: 0, urls: 0, status: null, lastCrawled: null });
});

test('the index is that of the latest day, whatever the order, and null without any', () => {
  const rows = [
    { Date: at('2025-03-05T00:00:00Z'), InIndex: 80, CrawlErrors: 2 },
    { Date: at('2025-03-06T00:00:00Z'), InIndex: 90, CrawlErrors: 1 },
    { Date: at('2025-03-04T00:00:00Z'), InIndex: 70, CrawlErrors: 5 }
  ];
  assert.deepEqual(indexState(rows), { day: '2025-03-06', pages: 90, errors: 1 });
  assert.equal(indexState([]), null);
  assert.equal(indexState(null), null);
});

test('the site is the origin of the site with its slash unless one is set', (t) => {
  const saved = { site: process.env.SITE_URL, bing: process.env.BING_WEBMASTER_SITE };
  t.after(() => {
    for (const [name, value] of [['SITE_URL', saved.site], ['BING_WEBMASTER_SITE', saved.bing]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  delete process.env.BING_WEBMASTER_SITE;
  process.env.SITE_URL = 'https://example.test/some/path';
  assert.equal(siteUrl(), 'https://example.test/');
});

test('visits from Bing count the engines showing its results, not Google', () => {
  for (const host of ['bing.com', 'duckduckgo.com', 'noai.duckduckgo.com', 'search.yahoo.com', 'ecosia.org']) assert.match(host, BING_REFERRER);
  for (const host of ['google.com', 'chatgpt.com', 'notbing.com', 'duckduckgo.com.example']) assert.doesNotMatch(host, BING_REFERRER);
  assert.match('google.fr', GOOGLE_REFERRER);
});
