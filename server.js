const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const fs = require('fs');
const path = require('path');
const connectDB = require('./config/database');
const { Tournament, Race, CrawlerDay } = require('./models');
const { crawlLogger } = require('./services/crawl-log');
const seoPages = require('./services/seo-pages');
const { parseSitePath, legacyTarget } = require('./helpers/site-routes');
const { isThinGame, isThinPlayer } = require('./helpers/thin-pages');
const { getGamesWithStatsCached } = require('./routes/games');
const { getPlayersList } = require('./routes/players');
const { COVERS_DIR, coverIds, coverPublicUrl } = require('./helpers/game-covers');
const { securityTxt } = require('./helpers/security-txt');
const { isIndexNowKey } = require('./helpers/indexnow');
const { 
  apiLimiter, 
  mediaLimiter,
  searchLimiter,
  validatePagination,
  errorHandler,
  mongoSanitize
} = require('./middleware/security');
require('dotenv').config({ quiet: true });

const app = express();
const PORT = process.env.PORT || 3000;
const SITEMAP_CACHE_TTL = 30 * 60 * 1000;
// A sitemap file holds at most 50,000 URLs; stay well below
const SITEMAP_MAX_URLS = 40000;
const SITE_URL = (process.env.SITE_URL || 'https://randomizer.games').replace(/\/+$/, '');
let sitemapCache = { files: null, expiresAt: 0, inFlight: null };

function xmlEscape(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatLastMod(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString();
}

// Last edit of each game history (public/data/history/<id>.json), by game id
async function historyDates() {
  const dir = path.join(__dirname, 'public', 'data', 'history');
  const files = (await fs.promises.readdir(dir).catch(() => [])).filter((file) => file.endsWith('.json'));
  const dates = await Promise.all(files.map((file) => fs.promises.stat(path.join(dir, file)).then((stat) => stat.mtime, () => null)));
  return new Map(files.map((file, i) => [file.slice(0, -5).toLowerCase(), dates[i]]).filter(([, date]) => date));
}

// The game pages list their cover too, for image search
function buildSitemapEntry(loc, lastmod, image) {
  const safeLoc = `${SITE_URL}${loc}`;
  const lastmodTag = lastmod ? `<lastmod>${xmlEscape(lastmod)}</lastmod>` : '';
  const imageTag = image ? `<image:image><image:loc>${xmlEscape(`${SITE_URL}${image}`)}</image:loc></image:image>` : '';
  return `<url><loc>${xmlEscape(safeLoc)}</loc>${lastmodTag}${imageTag}</url>`;
}

function buildUrlset(entries) {
  const urls = entries.map(([loc, lastmod, image]) => buildSitemapEntry(loc, lastmod, image)).join('');
  const imageNs = entries.some(([, , image]) => image) ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : '';
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${imageNs}>${urls}</urlset>`;
}

/**
 * Every sitemap file by name: "sitemap.xml" is the index, the others
 * ("sitemaps/players-1.xml"...) hold the URLs of one kind of page.
 */
async function generateSitemaps() {
  const staticEntries = [
    ['/', null],
    ['/games', null],
    ['/races', null],
    ['/tournaments', null],
    ['/players', null],
    ['/streams', null],
    ['/resources', null],
    ['/about', null],
    ['/terms', null]
  ];

  const [gamesWithStats, tournaments, players, races, covers, histories] = await Promise.all([
    getGamesWithStatsCached().then((result) => result.games.filter((game) => game.enabled !== false)),
    Tournament.find({}).select('_id updatedAt').sort({ updatedAt: -1 }).lean(),
    // The players list (racetime accounts deleted are out of it), with their counts
    getPlayersList(false).then((result) => result.players),
    // Most recent races only: older ones are reached through players and tournaments
    Race.find({}).select('_id updatedAt startedAt').sort({ startedAt: -1, updatedAt: -1 }).limit(1000).lean(),
    coverIds(),
    historyDates()
  ]);

  // Pages too thin for a search result (helpers/thin-pages.js) are left out.
  // A date is given only when it says the page changed: the syncs touch every
  // game's updatedAt, so a game page dates from its latest race or history edit.
  const groups = {
    pages: staticEntries,
    games: gamesWithStats
      .filter((game) => game?.id && !isThinGame({ ...game, hasHistory: histories.has(game.id.toLowerCase()) }))
      .map((game) => {
        const id = game.id.toLowerCase();
        const cover = covers.has(id) ? coverPublicUrl(id) : null;
        const changed = [game.lastRaceAt, histories.get(id)].filter(Boolean).map((date) => new Date(date)).sort((a, b) => b - a)[0];
        return [`/games/${encodeURIComponent(game.id)}`, formatLastMod(changed), cover];
      }),
    tournaments: tournaments.filter((tournament) => tournament?._id)
      .map((tournament) => [`/tournaments/${encodeURIComponent(String(tournament._id))}`, formatLastMod(tournament.updatedAt)]),
    players: players
      .filter((player) => player?.name && !isThinPlayer({ races: player.totalRaces, tournaments: player.tournamentsCount }))
      .map((player) => [
        player.userId ? `/players/${encodeURIComponent(player.userId)}` : `/players/name/${encodeURIComponent(player.name)}`,
        formatLastMod(player.lastRaceAt)
      ]),
    races: races.filter((race) => race?._id)
      .map((race) => [`/races/${encodeURIComponent(String(race._id))}`, formatLastMod(race.updatedAt || race.startedAt)])
  };

  const files = new Map();
  for (const [name, entries] of Object.entries(groups)) {
    for (let part = 0; part * SITEMAP_MAX_URLS < entries.length; part++) {
      const chunk = entries.slice(part * SITEMAP_MAX_URLS, (part + 1) * SITEMAP_MAX_URLS);
      const lastmod = chunk.map(([, date]) => date).filter(Boolean).sort().pop() || '';
      files.set(`sitemaps/${name}-${part + 1}.xml`, { xml: buildUrlset(chunk), lastmod });
    }
  }

  const index = Array.from(files, ([file, { lastmod }]) => (
    `<sitemap><loc>${xmlEscape(`${SITE_URL}/${file}`)}</loc>${lastmod ? `<lastmod>${xmlEscape(lastmod)}</lastmod>` : ''}</sitemap>`
  )).join('');
  files.set('sitemap.xml', {
    xml: `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${index}</sitemapindex>`
  });
  return files;
}

async function getSitemapCached(name) {
  if (!sitemapCache.files || sitemapCache.expiresAt <= Date.now()) {
    if (!sitemapCache.inFlight) {
      sitemapCache.inFlight = generateSitemaps()
        .then((files) => {
          sitemapCache.files = files;
          sitemapCache.expiresAt = Date.now() + SITEMAP_CACHE_TTL;
          return files;
        })
        .finally(() => {
          sitemapCache.inFlight = null;
        });
    }
    await sitemapCache.inFlight;
  }
  return sitemapCache.files.get(name)?.xml || null;
}

// Trust proxy (important for rate limiting behind reverse proxy)
app.set('trust proxy', 1);

// One host per page: www.randomizer.games (or any other name pointing here)
// would duplicate every URL in search results
const SITE_HOST = new URL(SITE_URL).host;
app.use((req, res, next) => {
  if (process.env.NODE_ENV !== 'production' || req.path === '/api/health') return next();
  if (req.get('host') === SITE_HOST && req.protocol === 'https') return next();
  res.redirect(301, `${SITE_URL}${req.originalUrl}`);
});

// What the verified search engine crawlers fetch each day (admin Audience tab)
app.use(crawlLogger(CrawlerDay));

// Security middleware
app.use(helmet());

// CORS configuration - restrict in production
const corsOptions = {
  origin: process.env.NODE_ENV === 'production' 
    ? [
        'https://randomizer.games',
        'https://www.randomizer.games',
        // HTTPS subdomains only, anchored on both ends
        /^https:\/\/([a-z0-9-]+\.)+randomizer\.games$/
      ]
    : '*',
  credentials: true,
  optionsSuccessStatus: 200
};
app.use(cors(corsOptions));

app.use(compression());

// Cookie parser for admin sessions
app.use(cookieParser());

app.use(express.json({ 
  limit: '1mb' // Prevent payload attacks
}));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// MongoDB injection protection (after the body parsers, so it sees the body)
app.use(mongoSanitize);

// Adjust CSP and Permissions-Policy to avoid browser warnings when served via tunnels
// Allow blob: for images (used by some browsers when loading blobs) and set a
// conservative Permissions-Policy to avoid unrecognized-feature warnings.
app.use((req, res, next) => {
  try {
    // Content Security Policy: scripts only from our own files. Inline
    // scripts and inline event handlers (onclick=, onerror=...) are refused,
    // so markup injected through third-party data (race goals, tournament or
    // player names) cannot run code. Pages use data-* attributes instead
    // (see public/js/ui-events.js and the admin dispatcher).
    // Inline styles stay allowed: the templates rely on style="" attributes.
    const csp = "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self'; connect-src 'self'; img-src 'self' data: blob:; script-src 'self'; script-src-attr 'none'; style-src 'self' 'unsafe-inline';";
    res.setHeader('Content-Security-Policy', csp);

    // Permissions-Policy: define a minimal, widely-supported set to avoid browser warnings
    // (features set to () disable them). This avoids sending newer/unrecognized tokens.
    const perms = 'geolocation=(), microphone=(), camera=(), display-capture=()';
    res.setHeader('Permissions-Policy', perms);
  } catch (e) {
    // if headers cannot be set for some reason, ignore and continue
  }
  next();
});

// Search engines show the favicon next to results: serve the real icon, a
// square PNG whose side is a multiple of 48 px as Google asks.
app.get('/favicon.ico', (req, res) => {
  res.type('image/png');
  res.sendFile(path.join(__dirname, 'public', 'assets', 'favicon-48.png'), { maxAge: '7d' });
});

// Old addresses (/game-detail.html?id=hk, /games.html, /index.html) lead to
// the current ones, so shared and indexed links keep working
app.get(/^\/[a-z-]+\.html$/, async (req, res, next) => {
  try {
    const target = legacyTarget(req.path, req.query);
    if (!target) return next();
    if (target.raceUrl) {
      const racePath = target.raceUrl.replace(/^https?:\/\/racetime\.gg/i, '').replace(/^\/+/, '');
      const race = await Race.findOne({ url: { $in: [racePath, `/${racePath}`] } }).select('_id').lean();
      if (!race) return next();
      return res.redirect(301, target.rest(`/races/${race._id}`));
    }
    res.redirect(301, target.path);
  } catch (error) {
    next(error);
  }
});

// Public pages get their title, description, canonical, social and JSON-LD
// tags rendered on the server so crawlers that skip JavaScript see them.
app.use(async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  try {
    const route = parseSitePath(req.path);
    if (!route) return next();
    if (route.redirect) {
      // Always a path of this site: "//host" or "/\host" would leave it
      if (!/^\/(?![/\\])/.test(route.redirect)) return next();
      const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
      // In production the address starts with the site's own origin, so it
      // cannot lead elsewhere; locally SITE_URL may name the production site
      const origin = process.env.NODE_ENV === 'production' ? SITE_URL : '';
      return res.redirect(301, `${origin}${route.redirect}${query}`);
    }
    const page = await seoPages.renderPage({ ...route, params: { ...req.query, ...route.params } }, SITE_URL);
    if (!page) return next();
    res.status(page.status);
    res.set('Cache-Control', 'no-cache');
    res.type('html').send(page.html);
  } catch (error) {
    next(error);
  }
});

app.get(['/sitemap.xml', '/sitemaps/:file.xml'], async (req, res, next) => {
  try {
    const xml = await getSitemapCached(req.params.file ? `sitemaps/${req.params.file}.xml` : 'sitemap.xml');
    if (!xml) return next();
    res.type('application/xml');
    res.send(xml);
  } catch (error) {
    next(error);
  }
});

// Where to report a vulnerability (RFC 9116). express.static skips dot folders
// such as /.well-known, hence a route of its own
app.get(['/.well-known/security.txt', '/security.txt'], (req, res) => {
  res.type('text/plain; charset=utf-8');
  res.set('Cache-Control', 'public, max-age=86400');
  res.send(securityTxt());
});

// IndexNow key (scripts/submit-indexnow.js): the engines fetch it to check that
// the pages submitted for the site come from the site
const INDEXNOW_KEY = isIndexNowKey(process.env.INDEXNOW_KEY) ? process.env.INDEXNOW_KEY : null;
if (INDEXNOW_KEY) {
  app.get(`/${INDEXNOW_KEY}.txt`, (req, res) => {
    res.type('text/plain; charset=utf-8');
    res.send(INDEXNOW_KEY);
  });
}

// Serve static files. Images rarely change, so browsers may reuse them for a
// day instead of revalidating each one on every page view. JS/CSS keep the
// default (always revalidated) because their URLs are not versioned.
app.use('/assets', express.static(path.join(__dirname, 'public', 'assets'), { maxAge: '1d' }));
// The covers were PNG in /assets until October 2026, then PNG in /assets/covers
// until November 2026: their old URLs, shared or indexed by image search, lead
// to the WebP
app.get(['/assets/:file.png', '/assets/covers/:file.png'], (req, res, next) => {
  const id = req.params.file;
  if (id !== path.basename(id) || !fs.existsSync(path.join(COVERS_DIR, `${id}.webp`))) return next();
  res.set('Cache-Control', 'public, max-age=604800');
  res.redirect(301, coverPublicUrl(id));
});
app.use(express.static(path.join(__dirname, 'public')));

// Crawlers fetch the API to render the pages, but its JSON is not a page to list
app.use('/api/', (req, res, next) => {
  res.set('X-Robots-Tag', 'noindex');
  next();
});

// Apply rate limiting to all API routes (images have their own budget)
app.use('/api/', apiLimiter);
app.use('/api/', mediaLimiter);

// Apply pagination validation to routes that use it
app.use('/api/tournaments', validatePagination);
app.use('/api/runs', validatePagination);
app.use('/api/players', validatePagination);

// Apply stricter rate limiting to search
app.use('/api/search', searchLimiter);

// API Routes
app.use('/api/games', require('./routes/games'));
app.use('/api/tournaments', require('./routes/tournaments'));
app.use('/api/runs', require('./routes/runs'));
app.use('/api/players', require('./routes/players'));
app.use('/api/sync', require('./routes/sync'));
app.use('/api/racetime', require('./routes/racetime'));
app.use('/api/avatar', require('./routes/avatar'));
app.use('/api/streams', require('./routes/streams'));
app.use('/api/search', require('./routes/search'));
app.use('/api/proxy-image', require('./routes/proxy-image'));
app.use('/api/seen', require('./routes/audience'));

// Admin routes (authenticated: no general rate limit, the login has its own)
app.use('/api/admin', require('./routes/admin'));

// Health check
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    timestamp: new Date().toISOString(),
    version: '2.0.0'
  });
});

// Unknown API routes answer JSON; unknown pages get the 404 page
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});
app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});

// Error handling - use secure error handler
app.use(errorHandler);

// Start server
const startServer = async () => {
  try {
    // Connect to MongoDB first
    await connectDB();
    
    // In production only the reverse proxy on the same machine talks to the
    // app; HOST overrides it (0.0.0.0 for a container, for instance)
    const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '127.0.0.1' : undefined);
    app.listen(PORT, host, () => {
      console.log(`🚀 Randomizer API running on http://localhost:${PORT}`);
      console.log(`📊 Environment: ${process.env.NODE_ENV}`);
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
};

startServer();

module.exports = app;
