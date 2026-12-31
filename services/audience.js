// Site audience, measured without cookies and without a third party.
// Each page view is stored with a visitor id that is a hash of the address and
// browser salted with a random value of the day: the salt is dropped after two
// days, so a visitor can be counted within a day but never followed across days
// or traced back to an address. Links followed to other sites are counted the same
// way: they tell a visitor who saw a single page and left with what they came for
// from one who gave up. Both expire after 13 months.

const crypto = require('crypto');
const { PageView, OutboundClick, AudienceSalt } = require('../models');
const { parseSitePath } = require('../helpers/site-routes');

const TIME_ZONE = 'Europe/Paris';

// Robots, link previews and scripts: a browser user agent never contains these
const BOT_AGENT = /bot\b|bot\/|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|discord|telegram|whatsapp|skype|curl|wget|python|axios|node-fetch|undici|go-http|java\/|okhttp|httpclient|libwww|scrapy|phantom|puppeteer|playwright|selenium|monitor|uptime|pingdom|feedfetcher|mediapartners|yandex|baidu|semrush|ahrefs|mj12|petalbot|bytespider|gptbot|chatgpt|claude|anthropic|perplexity|ccbot|amazonbot|applebot|googleother|google-extended/i;

function isBot(userAgent) {
  return !userAgent || !/^Mozilla\//.test(userAgent) || BOT_AGENT.test(userAgent);
}

function deviceOf(userAgent) {
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(userAgent)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android/i.test(userAgent)) return 'mobile';
  return 'desktop';
}

function browserOf(userAgent) {
  if (/Edg(e|A|iOS)?\//.test(userAgent)) return 'Edge';
  if (/OPR\/|Opera/.test(userAgent)) return 'Opera';
  if (/SamsungBrowser/.test(userAgent)) return 'Samsung Internet';
  if (/Firefox|FxiOS/.test(userAgent)) return 'Firefox';
  if (/Chrome|CriOS|Chromium/.test(userAgent)) return 'Chrome';
  if (/Safari/.test(userAgent)) return 'Safari';
  return 'Autre';
}

// The calendar day in Paris, "2026-11-02"
function dayOf(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(date);
}

const saltCache = new Map();

async function saltOf(day) {
  if (saltCache.has(day)) return saltCache.get(day);
  // Two processes may create the salt of a new day at once: the unique index
  // keeps the first, and both read it back
  await AudienceSalt.updateOne(
    { day },
    { $setOnInsert: { salt: crypto.randomBytes(32).toString('hex') } },
    { upsert: true }
  ).catch((error) => { if (error.code !== 11000) throw error; });
  const { salt } = await AudienceSalt.findOne({ day }).lean();
  saltCache.clear();
  saltCache.set(day, salt);
  return salt;
}

async function visitorOf(ip, userAgent, at) {
  const salt = await saltOf(dayOf(at));
  return crypto.createHash('sha256').update(`${salt}|${ip}|${userAgent}`).digest('hex').slice(0, 16);
}

// Only the host of another site is kept ("https://www.google.com/search" -> "google.com")
function externalHost(url, siteHost) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    return host && host !== siteHost.replace(/^www\./, '') ? host : null;
  } catch {
    return null;
  }
}

/**
 * The page and the visitor behind an address and a request, or null when they
 * should not count (not a page of the site, robot).
 */
async function describeVisit({ pathname, ip, userAgent, at }) {
  if (isBot(userAgent)) return null;
  const route = parseSitePath(String(pathname || '').split('?')[0]);
  if (!route || route.redirect) return null;
  return {
    at,
    path: route.path,
    page: route.file.slice(1, -'.html'.length),
    lang: route.lang,
    visitor: await visitorOf(ip, userAgent, at)
  };
}

async function describeView({ referrer, siteHost, source, ...request }) {
  const visit = await describeVisit(request);
  return visit && {
    ...visit,
    referrer: externalHost(referrer, siteHost),
    device: deviceOf(request.userAgent),
    browser: browserOf(request.userAgent),
    source
  };
}

async function recordView(input) {
  const view = await describeView({ ...input, source: 'browser' });
  if (view) await PageView.create(view);
  return view;
}

// A link of the page followed to another site
async function describeClick({ to, siteHost, ...request }) {
  const host = externalHost(to, siteHost);
  const visit = host && await describeVisit(request);
  return visit ? { ...visit, to: host } : null;
}

async function recordClick(input) {
  const click = await describeClick(input);
  if (click) await OutboundClick.create(click);
  return click;
}

// Visits: one per visitor and day, since the visitor id changes every day
const DAY = { $dateToString: { date: '$at', format: '%Y-%m-%d', timezone: TIME_ZONE } };
const VISIT = { day: DAY, visitor: '$visitor' };
const countIf = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });
const ONE_PAGE = { $eq: ['$views', 1] };

function top(model, match, field, limit) {
  return model.aggregate([
    { $match: { ...match, [field]: { $ne: null } } },
    { $group: { _id: `$${field}`, views: { $sum: 1 }, visitors: { $addToSet: { $concat: [DAY, '$visitor'] } } } },
    { $project: { _id: 0, key: '$_id', views: 1, visits: { $size: '$visitors' } } },
    { $sort: { visits: -1, views: -1 } },
    { $limit: limit }
  ]);
}

async function totals(match) {
  const [row] = await PageView.aggregate([
    { $match: match },
    { $group: { _id: VISIT, views: { $sum: 1 } } },
    { $group: { _id: null, visits: { $sum: 1 }, views: { $sum: '$views' }, bounces: countIf(ONE_PAGE) } }
  ]);
  return { visits: row?.visits || 0, views: row?.views || 0, bounces: row?.bounces || 0 };
}

/**
 * The visits that followed a link to another site, among all of them and among
 * those of a single page, with the sites opened and the pages left. Counted from
 * the first click recorded: null before it.
 */
async function outbound(from, to) {
  const first = await OutboundClick.findOne().sort({ at: 1 }).select('at').lean();
  if (!first) return null;
  const since = first.at > from ? first.at : from;
  const match = { at: { $gte: since, $lte: to } };
  const [[row], sites, pages] = await Promise.all([
    PageView.aggregate([
      { $match: match },
      { $group: { _id: VISIT, views: { $sum: 1 } } },
      { $unionWith: {
        coll: OutboundClick.collection.name,
        pipeline: [{ $match: match }, { $group: { _id: VISIT, clicks: { $sum: 1 } } }]
      } },
      { $group: { _id: '$_id', views: { $sum: '$views' }, clicks: { $sum: '$clicks' } } },
      { $match: { views: { $gt: 0 } } },
      { $group: {
        _id: null,
        visits: { $sum: 1 },
        followed: countIf('$clicks'),
        bounces: countIf(ONE_PAGE),
        bouncesFollowed: countIf({ $and: [ONE_PAGE, '$clicks'] })
      } }
    ]),
    top(OutboundClick, match, 'to', 15),
    top(OutboundClick, match, 'path', 15)
  ]);
  return {
    since,
    visits: row?.visits || 0,
    followed: row?.followed || 0,
    bounces: row?.bounces || 0,
    bouncesFollowed: row?.bouncesFollowed || 0,
    sites,
    pages
  };
}

/**
 * The audience of the last `days` days, and of the days before for comparison
 */
async function summarize(days, now = new Date()) {
  const from = new Date(now.getTime() - days * 86400000);
  const before = new Date(from.getTime() - days * 86400000);
  const match = { at: { $gte: from, $lte: now } };

  const [current, previous, daily, pages, pageTypes, referrers, langs, devices, browsers, live, first, outboundLinks] = await Promise.all([
    totals(match),
    totals({ at: { $gte: before, $lt: from } }),
    PageView.aggregate([
      { $match: match },
      { $group: { _id: VISIT, views: { $sum: 1 } } },
      { $group: { _id: '$_id.day', visits: { $sum: 1 }, views: { $sum: '$views' } } },
      { $project: { _id: 0, day: '$_id', visits: 1, views: 1 } },
      { $sort: { day: 1 } }
    ]),
    top(PageView, match, 'path', 20),
    top(PageView, match, 'page', 20),
    top(PageView, match, 'referrer', 15),
    top(PageView, match, 'lang', 10),
    top(PageView, match, 'device', 5),
    top(PageView, match, 'browser', 10),
    PageView.distinct('visitor', { at: { $gte: new Date(now.getTime() - 5 * 60000) } }),
    PageView.findOne().sort({ at: 1 }).select('at').lean(),
    outbound(from, now)
  ]);

  return {
    days,
    from,
    to: now,
    firstViewAt: first?.at || null,
    liveVisitors: live.length,
    current,
    previous,
    daily,
    pages,
    pageTypes,
    referrers,
    langs,
    devices,
    browsers,
    outbound: outboundLinks
  };
}

// Set on a browser the admin used (routes/admin.js): its views are not counted
const NOT_AUDIENCE_COOKIE = 'notAudience';

module.exports = {
  NOT_AUDIENCE_COOKIE, isBot, deviceOf, browserOf, dayOf, externalHost,
  describeView, recordView, describeClick, recordClick, summarize
};
