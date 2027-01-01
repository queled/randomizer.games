// Server-side SEO for the public HTML pages.
//
// The pages are static files whose metadata used to be set only by
// public/js/seo.js once the browser ran it. Crawlers that do not execute
// JavaScript (social previews, Bing, Discord, Slack...) saw a bare <title>.
// This module renders the title, description, canonical, Open Graph,
// Twitter and JSON-LD tags into the HTML before it is sent, looking up the
// game, tournament, player or race for the detail pages.

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { Game, Tournament, Player, Race, MarathonRun } = require('../models');
const { calculateTournamentStatus } = require('../helpers/tournament-status');
const { buildPlayerRacesFilter } = require('../helpers/player-races-filter');
const { listPlayerTournaments, participantLabel } = require('../helpers/player-tournaments');
const { loadOwnNames, findPlayerByName, namesRacedWithoutAccount } = require('../helpers/player-identity');
const { gameLabel, tournamentGameLabel } = require('../helpers/game-label');
const { categoryLabel, multiworldRaceName } = require('../helpers/multiworld-races');
const { coverUrl, historyIds } = require('../helpers/game-covers');
const { readHistory } = require('../helpers/game-history');
const { getExplicitRacetimeSlugs } = require('../helpers/game-matching');
const { visibleResources } = require('../helpers/game-resources');
const { officialLink } = require('../helpers/official-link');
const { gameTabs } = require('../helpers/game-tabs');
const { sameSeries } = require('../helpers/game-series');
const { cachedGameStats, cachedGamesWithStats } = require('../routes/games');
const { cachedPlayersList } = require('../routes/players');
const { cachedLiveStreams } = require('../routes/streams');
const { knownRanking } = require('./racetime-leaderboards');
const { LANGUAGES, localizedPath } = require('../helpers/site-routes');
const { texts, fill, count } = require('./seo-texts');
const { isThinGame, isThinPlayer } = require('../helpers/thin-pages');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
// Square logo for social previews and the Organization logo
const DEFAULT_IMAGE_PATH = '/assets/icon-512.png';

// Public page templates; their titles and descriptions are in seo-texts.js.
// The search and comparison pages answer any query: not worth indexing.
const PAGE_ROBOTS = {
  '/search.html': 'noindex,follow',
  '/compare-players.html': 'noindex,follow'
};
const PAGE_FILES = Object.keys(texts('en').pages);

const templateCache = new Map();

function htmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// JSON inside <script type="application/ld+json"> must not be able to close the tag.
function jsonLdEscape(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

function normalizeDescription(text, maxLength = 160) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  const clipped = normalized.slice(0, maxLength - 1);
  const boundary = clipped.lastIndexOf(' ');
  return `${(boundary > 100 ? clipped.slice(0, boundary) : clipped).trim()}...`;
}

function absoluteUrl(siteUrl, input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  try {
    const resolved = new URL(raw, `${siteUrl}/`);
    return /^https?:$/i.test(resolved.protocol) ? resolved.href : '';
  } catch {
    return '';
  }
}

function breadcrumb(siteUrl, items, lang = 'en') {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: absoluteUrl(siteUrl, localizedPath(lang, item.url))
    }))
  };
}

function compact(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined && value !== null && value !== ''));
}

async function findGameForRaceCategory(category) {
  const slug = String(category || '').toLowerCase().trim();
  if (!slug) return null;
  return Game.findOne({
    $or: [
      { 'integrations.racetime.gameSlug': slug },
      { 'integrations.racetime.gameSlugs': slug },
      { id: slug }
    ]
  }).select('id name official randomizer').lean();
}

// Latest tournaments of a game linked from its page before the scripts list them
const GAME_TOURNAMENT_LINKS = 30;

/**
 * The title of a game page: its name, then what the page holds for that game,
 * so the words people search with are in it. Only the name while the counts
 * are not known.
 */
function gameTitle(displayTitle, stats, hasHistory, lang) {
  if (!stats) return `${displayTitle} - Randomizer`;
  const t = texts(lang);
  const topics = [
    stats.totalRaces && t.topics.races,
    stats.totalTournaments && t.topics.tournaments,
    stats.totalRaces && t.topics.leaderboards
  ].filter(Boolean);
  // A game followed for its randomizer only: what its page tells about it
  if (!topics.length) topics.push(...[hasHistory && t.topics.history, t.topics.resources].filter(Boolean));
  const list = topics.length > 1 ? `${topics.slice(0, -1).join(', ')}${t.and}${topics.at(-1)}` : topics[0];
  return fill(t.gameTitle, { title: displayTitle, topics: list });
}

async function gameMeta(query, siteUrl, lang) {
  const t = texts(lang);
  const id = String(query.id || '').trim();
  if (!id) return null;
  const game = await Game.findOne({ id, enabled: { $ne: false } }).lean();
  if (!game) return null;

  const displayTitle = gameLabel(game) || 'Game';
  const gameName = game.official?.name || game.name || displayTitle;
  // Each page gets its own description: what the randomizer does (the first
  // sentence of its history) and how much of it the site follows
  const [history, stats, tournaments, marathonRun, series] = await Promise.all([
    readHistory(game.id).catch(() => null),
    cachedGameStats(game.id),
    Tournament.find({ $or: [{ game: game._id }, { otherGames: game._id }] }).sort({ startDate: -1 }).limit(GAME_TOURNAMENT_LINKS).select('name').lean(),
    MarathonRun.exists({ gameSlug: game.id }),
    seriesGames(game)
  ]);
  const intro = historyText(history?.intro, lang).trim();
  const firstSentence = intro.match(/^.+?[.!?](?=\s|$)/)?.[0] || intro;
  const counts = stats && [
    stats.totalRaces && count(lang, 'races', stats.totalRaces),
    stats.totalTournaments && count(lang, 'tournaments', stats.totalTournaments)
  ].filter(Boolean);
  const lead = displayTitle !== gameName ? fill(t.gameLead, { title: displayTitle, game: gameName }) : displayTitle;
  // The counts first: past 160 characters, search results cut the end
  const description = counts?.length
    ? `${fill(t.gameCounts, { title: displayTitle, counts: counts.join(t.and) })} ${firstSentence}`.trim()
    : (firstSentence ? `${firstSentence} ${t.gameFallback}` : fill(t.gameFallbackLead, { lead }));
  const canonicalPath = `/games/${encodeURIComponent(game.id)}`;
  const image = coverUrl(game.id);
  const resources = visibleResources(game.resources);
  const link = officialLink(resources.officialSite?.url);
  const tabs = gameTabs({
    game,
    resources,
    stats,
    racetimeSlugs: getExplicitRacetimeSlugs(game),
    ranked: knownRanking(game),
    hasHistory: Boolean(history),
    hasMarathonRuns: Boolean(marathonRun),
    liveStreams: cachedLiveStreams(game.id)
  });

  // Counts not computed yet (server just started): indexable until known
  const thin = stats && isThinGame({ ...stats, hasHistory: Boolean(history) });

  return {
    title: gameTitle(displayTitle, stats, Boolean(history), lang),
    robots: thin ? 'noindex,follow' : undefined,
    heading: displayTitle,
    description,
    canonicalPath,
    image,
    historyHtml: renderHistory(history, lang, game.latestReleases),
    tournamentsHtml: renderLinks(
      tournaments.filter((tournament) => tournament.name).map((tournament) => ({ path: `/tournaments/${tournament._id}`, label: tournament.name })),
      lang,
      'page-links'
    ),
    tabs,
    // The header and the games of the series, which game-detail.js completes
    // (races and tournaments in progress) and translates
    fills: [
      ['<h2 id="game-title"></h2>', `<h2 id="game-title">${htmlEscape(gameName)}</h2>`],
      ['<div id="game-actions" class="game-overview-actions">', `<div id="game-actions" class="game-overview-actions">${renderGameActions(link, tabs, lang)}`],
      ['<div id="game-overview" class="game-overview"></div>', `<div id="game-overview" class="game-overview">${renderGameFigures(game, stats, lang)}</div>`],
      ['<section id="game-series" class="game-series"></section>', renderSeries(series, lang)]
    ],
    jsonLd: [
      breadcrumb(siteUrl, [
        { name: t.crumbs.home, url: '/' },
        { name: t.crumbs.games, url: '/games' },
        { name: displayTitle, url: canonicalPath }
      ], lang),
      // The page is about the randomizer, a modified version of the base game:
      // its site is the randomizer's, never the base game's
      compact({
        '@context': 'https://schema.org',
        '@type': 'VideoGame',
        name: displayTitle,
        url: absoluteUrl(siteUrl, localizedPath(lang, canonicalPath)),
        inLanguage: lang,
        image: absoluteUrl(siteUrl, image) || undefined,
        description: normalizeDescription(intro || description, 500),
        isBasedOn: displayTitle !== gameName ? compact({
          '@type': 'VideoGame',
          name: gameName,
          gamePlatform: game.platforms?.length ? game.platforms : undefined
        }) : undefined,
        sameAs: link ? [link.url] : undefined
      })
    ]
  };
}

// The other games of the game's series; their counts, computed with the games
// list, put the most played first once the server has them
async function seriesGames(game) {
  if (!game.series) return [];
  const games = cachedGamesWithStats()
    || await Game.find({ series: { $nin: [null, ''] } }).select('id name official.name official.releaseYear series enabled').lean();
  return sameSeries(game, games);
}

// A history text in the language of the page: histories are written in English
// and French, the other languages take the English one
function historyText(value, lang) {
  if (!value || typeof value === 'string') return value || '';
  return value[lang] || value.en || value.fr || '';
}

const LINK_KEYS = { visit: 'linkVisit', download: 'linkDownload', view: 'linkView' };

/**
 * The buttons of a game page: straight to the randomizer, then to the other
 * resources when their tab is not the open one. Without an official link, the
 * resources are the main button.
 */
function renderGameActions(link, tabs, lang) {
  const t = texts(lang);
  const main = link
    ? `<a class="home-hero-btn home-hero-btn-primary" href="${htmlEscape(link.url)}" target="_blank" rel="noopener noreferrer" data-i18n="gameDetail.${LINK_KEYS[link.action]}" data-i18n-params="${htmlEscape(JSON.stringify({ place: link.place }))}">${htmlEscape(fill(t.gameLink[link.action], { place: link.place }))}</a>`
    : '';
  const start = tabs.moreResources && !(link && tabs.open === 'resources')
    ? `<button type="button" class="home-hero-btn${link ? '' : ' home-hero-btn-primary'}" data-open-tab="resources" data-i18n="gameDetail.ctaStart">${htmlEscape(t.getStarted)}</button>`
    : '';
  return main + start;
}

// Release year and counts, without links: game-detail.js draws them again with
// their links and what is going on now
function renderGameFigures(game, stats, lang) {
  const year = game.official?.releaseYear;
  const figures = [
    year && `<span>${htmlEscape(fill(texts(lang).released, { year }))}</span>`,
    ...['races', 'tournaments'].map((key) => {
      const n = stats?.[key === 'races' ? 'totalRaces' : 'totalTournaments'];
      // The number, whatever separates its thousands in the language
      return n && `<span>${count(lang, key, n).replace(/^[\d\s.,]+(?=\s)/, '<strong>$&</strong>')}</span>`;
    })
  ].filter(Boolean);
  return figures.length ? `<div class="game-overview-figures">${figures.join('')}</div>` : '';
}

// Other games of the series, as small covers leading to their pages
function renderSeries(games, lang) {
  if (!games.length) return '';
  const cards = games.map((game) => {
    const cover = coverUrl(game.id);
    const picture = cover
      ? `<img src="${htmlEscape(cover)}" alt="" width="256" height="360" loading="lazy" decoding="async">`
      : `<span class="series-card-missing" aria-hidden="true"><span class="poster-missing-name">${htmlEscape(game.id)}</span></span>`;
    return `
        <a class="series-card" href="${htmlEscape(localizedPath(lang, `/games/${encodeURIComponent(game.id)}`))}">${picture}<span class="series-card-name">${htmlEscape(game.name)}</span></a>`;
  }).join('');
  return `<section id="game-series" class="game-series">
      <h2 data-i18n="gameDetail.sameSeries">${htmlEscape(texts(lang).sameSeries)}</h2>
      <div class="series-grid">${cards}
      </div>
    </section>`;
}

/**
 * The tabs as helpers/game-tabs.js sorted them out: the empty ones hidden, the
 * page open on the chosen one.
 */
function renderTabs(html, { hidden, open, next }) {
  return html
    .replace('<div class="tabs-container">', `<div class="tabs-container" data-next-tab="${next}">`)
    .replace(/<button class="tab-btn(?: active)?" data-tab="(\w+)"([^>]*?)(?: hidden)?>/g, (match, tab, attrs) => (
      `<button class="tab-btn${tab === open ? ' active' : ''}" data-tab="${tab}"${attrs}${hidden.includes(tab) ? ' hidden' : ''}>`
    ))
    .replace(/(<div id="tab-content-(\w+)" class="tab-content" style="display:)\w+;"/g, (match, start, tab) => (
      `${start}${tab === open ? 'block' : 'none'};"`
    ));
}

// Projects shown on the last line of a history
const LATEST_RELEASES = 3;

/**
 * The last line of a history: the latest release of each of the game's projects
 * (Game.latestReleases), which scripts/sync-project-releases.js keeps up to date.
 */
function renderLatestReleases(releases, lang) {
  const shown = (releases || []).filter((release) => /^https?:\/\//i.test(String(release.url || ''))).slice(0, LATEST_RELEASES);
  if (!shown.length) return '';
  const format = (date, options) => new Intl.DateTimeFormat(lang, { ...options, timeZone: 'UTC' }).format(new Date(date));
  const month = format(shown[0].publishedAt, { month: 'long', year: 'numeric' });
  const lines = shown.map((release) => `
        <p class="history-text"><a href="${htmlEscape(release.url)}" target="_blank" rel="noopener noreferrer">${htmlEscape(release.version)}</a> · ${htmlEscape(release.project)}, ${htmlEscape(format(release.publishedAt, { dateStyle: 'long' }))}</p>`).join('');
  return `
      <li class="history-event history-latest">
        <span class="history-date">${htmlEscape(month.charAt(0).toUpperCase() + month.slice(1))}</span>
        <h3 class="history-title">${htmlEscape(texts(lang).latestRelease[shown.length > 1 ? 'other' : 'one'])}</h3>${lines}
      </li>`;
}

/**
 * The history of a game as game-detail.js draws it: in the HTML itself, crawlers
 * read the text that sets a game page apart without running the page scripts.
 */
function renderHistory(history, lang, releases) {
  if (!history) return '';
  const events = (history.events || []).map((event) => `
      <li class="history-event">
        <span class="history-date">${htmlEscape(historyText(event.date, lang))}</span>
        <h3 class="history-title">${htmlEscape(historyText(event.title, lang))}</h3>
        <p class="history-text">${htmlEscape(historyText(event.text, lang))}</p>
      </li>`).join('');
  const sources = (history.sources || [])
    .filter((source) => /^https?:\/\//i.test(String(source.url || '')))
    .map((source) => `<li><a href="${htmlEscape(source.url)}" target="_blank" rel="noopener noreferrer">${htmlEscape(source.label)}</a></li>`)
    .join('');
  const intro = historyText(history.intro, lang);
  return `${intro ? `
      <p class="history-intro">${htmlEscape(intro)}</p>` : ''}
      <ol class="history-timeline">${events}${renderLatestReleases(releases, lang)}
      </ol>${sources ? `
      <h3 class="history-sources-title">${htmlEscape(texts(lang).historySources)}</h3><ul class="history-sources">${sources}</ul>` : ''}
    `;
}

// Links as a plain list: the page scripts draw the real cards over or beside it
function renderLinks(links, lang, className) {
  if (!links.length) return '';
  const items = links.map(({ path: target, label }) => `<li><a href="${htmlEscape(localizedPath(lang, target))}">${htmlEscape(label)}</a></li>`).join('');
  return `<ul class="${className}">${items}</ul>`;
}

/**
 * Every game worth a search result, by name, for the games list read without
 * its scripts (the grid is drawn from the API): crawlers that do not run them
 * still find a link to each game page.
 */
function gameLinks(games, histories) {
  return games
    .filter((game) => game?.id && game.enabled !== false && !isThinGame({ ...game, hasHistory: histories.has(game.id.toLowerCase()) }))
    .map((game) => ({ path: `/games/${encodeURIComponent(game.id)}`, label: gameLabel(game) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }));
}

// Where a player's page is: by racetime account, by name without one
function playerPath({ userId, name }) {
  if (userId) return `/players/${encodeURIComponent(userId)}`;
  return name ? `/players/name/${encodeURIComponent(name)}` : null;
}

// One link per player, by name: an order that tells nothing of the results
function playerLinks(players) {
  const byPath = new Map();
  for (const player of players) {
    const target = playerPath(player);
    if (target && player.name && !byPath.has(target)) byPath.set(target, { path: target, label: player.name });
  }
  return [...byPath.values()].sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }));
}

// The latest racers, as links in the players page: its cards are drawn by a script, a few
// at a time. The sitemap has every player.
const PLAYERS_PAGE_LINKS = 1000;

function recentPlayerLinks(players) {
  return playerLinks(players
    .filter((player) => !isThinPlayer({ races: player.totalRaces, tournaments: player.tournamentsCount }))
    .sort((a, b) => new Date(b.lastRaceAt || 0) - new Date(a.lastRaceAt || 0))
    .slice(0, PLAYERS_PAGE_LINKS));
}

// Made once per players list, which is the same object until it is computed again
const playersPageLinks = new WeakMap();

// A bracket description comes as HTML: its text only, on one line
function plainText(html) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (match, name) => entities[name])
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The title of a tournament page, with its game unless the name of the
 * tournament says it already.
 */
function tournamentTitle(name, game, lang) {
  const named = game && !String(name).toLowerCase().includes(game.toLowerCase());
  // The game takes the place of the word "tournament", most names having it already
  return named ? `${name} - ${game} - Randomizer` : fill(texts(lang).tournamentTitle, { name });
}

const TOURNAMENT_STATUS_KEYS = { 'à venir': 'upcoming', 'en cours': 'ongoing', 'terminé': 'completed' };

function tournamentStatus(tournament, lang) {
  if (!tournament.startDate && !tournament.endDate) return '';
  return texts(lang).status[TOURNAMENT_STATUS_KEYS[calculateTournamentStatus(tournament)]] || '';
}

async function tournamentMeta(query, siteUrl, lang) {
  const t = texts(lang);
  const id = String(query.id || '').trim();
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  const tournament = await Tournament.findById(id).populate('game', 'id name official randomizer').lean();
  if (!tournament) return null;

  const knownGame = tournamentGameLabel(tournament);
  const tournamentGame = knownGame || 'randomizer';
  const status = tournamentStatus(tournament, lang);
  const participants = Number(tournament.participantsCount) || (Array.isArray(tournament.participants) ? tournament.participants.length : 0);
  // "Upcoming <game> tournament" in English, "Tournoi <game> à venir" in French
  const description = fill(t.tournamentDescription, {
    name: tournament.name,
    game: tournamentGame,
    status: status ? (t.statusAfter ? ` ${status}` : `${status} `) : '',
    participants: participants ? fill(t.tournamentParticipants, { participants: count(lang, 'participants', participants) }) : ''
  });
  const canonicalPath = `/tournaments/${encodeURIComponent(String(tournament._id))}`;
  const image = coverUrl(tournament.game?.id);

  return {
    title: tournamentTitle(tournament.name, knownGame, lang),
    heading: tournament.name,
    description,
    canonicalPath,
    image,
    // What tournament-detail.js writes once loaded, results left to it: the
    // participants are in their own tab, by name
    fills: [
      tournament.game?.id && knownGame && [
        '<p id="tournament-game" class="tournament-game-name"></p>',
        `<p id="tournament-game" class="tournament-game-name"><a href="${htmlEscape(localizedPath(lang, `/games/${encodeURIComponent(tournament.game.id)}`))}" style="color:inherit;text-decoration:none;">${htmlEscape(knownGame)}</a></p>`
      ],
      participants && [
        '<p id="participants-count" class="info-value-lg">-</p>',
        `<p id="participants-count" class="info-value-lg">${participants}</p>`
      ],
      plainText(tournament.description) && [
        /<div id="description-container" class="tournament-description">([\s\S]*?)<p id="tournament-description"><\/p>/,
        (match, label) => `<div id="description-container" class="tournament-description" style="display:block;">${label}<p id="tournament-description">${htmlEscape(plainText(tournament.description))}</p>`
      ],
      [
        /(<div id="participants-list" class="participants-list">)[\s\S]*?(<\/div>)/,
        (match, open, close) => {
          const links = renderLinks(playerLinks((tournament.participants || []).map((part) => ({ userId: part.racetimeUserId, name: participantLabel(part) }))), lang, 'page-links page-links-columns');
          return links ? `${open}${links}${close}` : match;
        }
      ]
    ].filter(Boolean),
    jsonLd: [
      breadcrumb(siteUrl, [
        { name: t.crumbs.home, url: '/' },
        { name: t.crumbs.tournaments, url: '/tournaments' },
        { name: tournament.name, url: canonicalPath }
      ], lang),
      // Google requires a start date on an Event: undated tournaments get none
      tournament.startDate && compact({
        '@context': 'https://schema.org',
        '@type': 'Event',
        name: tournament.name,
        url: absoluteUrl(siteUrl, localizedPath(lang, canonicalPath)),
        startDate: tournament.startDate ? new Date(tournament.startDate).toISOString() : undefined,
        endDate: tournament.endDate ? new Date(tournament.endDate).toISOString() : undefined,
        eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode',
        // Challonge `url` is a bare slug: only a full address is a location
        location: { '@type': 'VirtualLocation', url: [tournament.fullUrl, tournament.url].find((u) => /^https?:\/\//i.test(String(u || ''))) || absoluteUrl(siteUrl, canonicalPath) },
        image: absoluteUrl(siteUrl, image) || undefined,
        description
      })
    ].filter(Boolean)
  };
}

// Latest races and tournaments of a player linked from their page before its scripts list them
const PLAYER_RACE_LINKS = 20;
const PLAYER_TOURNAMENT_LINKS = 30;

// Race count and most played games of a player, for a preview worth clicking.
async function playerRaceSummary(player, names) {
  const { filter } = buildPlayerRacesFilter({ userId: player.userId, names: await namesRacedWithoutAccount(Race, names) });
  const latest = await Race.find(filter).sort({ startedAt: -1 }).limit(PLAYER_RACE_LINKS).select('category goal startedAt multiworld games').maxTimeMS(3000).lean();
  const byCategory = await Race.aggregate([
    { $match: filter },
    // A multiworld race counts for the first game it was played with
    { $group: { _id: { $cond: [{ $eq: ['$multiworld', true] }, { $ifNull: [{ $arrayElemAt: ['$games', 0] }, '$category'] }, '$category'] }, count: { $sum: 1 } } }
  ]).option({ maxTimeMS: 3000 });

  // Several racetime categories can belong to one game
  const byGame = new Map();
  await Promise.all(byCategory.map(async ({ _id: category, count }) => {
    const game = await findGameForRaceCategory(category);
    const key = game?.id || category;
    const entry = byGame.get(key) || { name: gameLabel(game) || categoryLabel(category) || category, count: 0 };
    entry.count += count;
    byGame.set(key, entry);
  }));

  const games = [...byGame.values()].sort((a, b) => b.count - a.count);
  const labels = new Map();
  const categoryNames = [...new Set([...byCategory.map((row) => row._id), ...latest.flatMap((race) => [race.category, ...(race.games || [])])])];
  for (const category of categoryNames) labels.set(category, gameLabel(await findGameForRaceCategory(category)) || categoryLabel(category) || category);
  const raceGameName = (race) => (race.multiworld
    ? multiworldRaceName((race.games || []).map((id) => labels.get(id)), race.category)
    : labels.get(race.category) || race.category);
  return {
    total: games.reduce((sum, g) => sum + g.count, 0),
    games: games.slice(0, 2).map((g) => g.name).filter(Boolean),
    // "<game> - <goal> (<day>)", the day telling apart races of the same goal
    latest: latest.map((race) => ({
      path: `/races/${race._id}`,
      label: [
        [raceGameName(race), String(race.goal || '').trim()].filter(Boolean).join(' - '),
        race.startedAt ? `(${new Date(race.startedAt).toISOString().slice(0, 10)})` : ''
      ].filter(Boolean).join(' ')
    }))
  };
}

async function playerMeta(query, siteUrl, lang) {
  const t = texts(lang);
  const id = String(query.id || '').trim();
  const name = String(query.name || '').trim();
  let player = null;
  if (id) {
    player = await Player.findOne({ userId: id }).lean();
  } else if (name) {
    player = await findPlayerByName({ Player, Race, name });
  }
  if (!player) return null;
  const ownNames = await loadOwnNames(Player, player);

  const playerName = player.name || player.userId;
  // Counted as the page counts them (/api/players/:id/races and /tournaments).
  // A slow count must not cost the whole preview: fall back to the generic text.
  const [{ total: racesCount, games, latest, failed: countsFailed }, tournaments] = await Promise.all([
    playerRaceSummary(player, ownNames),
    listPlayerTournaments({ Tournament, userId: player.userId || null, names: ownNames })
  ]).catch((error) => {
    console.error('SEO counts failed for player:', error.message);
    return [{ total: 0, games: [], latest: [], failed: true }, []];
  });
  const tournamentsCount = tournaments.length;
  const facts = [
    racesCount && `${count(lang, 'races', racesCount)}${games.length ? ` (${games.join(', ')})` : ''}`,
    tournamentsCount && count(lang, 'tournaments', tournamentsCount)
  ].filter(Boolean);
  const description = facts.length
    ? fill(t.playerFacts, { name: playerName, facts: facts.join(', ') })
    : fill(t.playerFallback, { name: playerName });
  const canonicalPath = player.userId
    ? `/players/${encodeURIComponent(player.userId)}`
    : `/players/name/${encodeURIComponent(playerName)}`;
  const sameAs = [
    player.racetimeUrl,
    player.challongeUrl,
    player.twitch ? `https://www.twitch.tv/${encodeURIComponent(player.twitch)}` : ''
  ].filter((url) => /^https?:\/\//i.test(String(url || '')));

  return {
    title: fill(t.playerTitle, { name: playerName }),
    robots: !countsFailed && isThinPlayer({ races: racesCount, tournaments: tournamentsCount }) ? 'noindex,follow' : undefined,
    heading: playerName,
    description,
    canonicalPath,
    ogType: 'profile',
    // The lists player-detail.js draws as cards once loaded
    fills: [
      ['<div id="player-races-list" class="card-list"></div>', `<div id="player-races-list" class="card-list">${renderLinks(latest, lang, 'page-links')}</div>`],
      ['<div id="player-tournaments-list" class="card-list"></div>', `<div id="player-tournaments-list" class="card-list">${renderLinks(
        tournaments.filter((tournament) => tournament.name).slice(0, PLAYER_TOURNAMENT_LINKS).map((tournament) => ({ path: `/tournaments/${tournament._id}`, label: tournament.name })),
        lang,
        'page-links'
      )}</div>`]
    ],
    jsonLd: [
      breadcrumb(siteUrl, [
        { name: t.crumbs.home, url: '/' },
        { name: t.crumbs.players, url: '/players' },
        { name: playerName, url: canonicalPath }
      ], lang),
      {
        '@context': 'https://schema.org',
        '@type': 'ProfilePage',
        url: absoluteUrl(siteUrl, localizedPath(lang, canonicalPath)),
        inLanguage: lang,
        mainEntity: compact({
          '@type': 'Person',
          name: playerName,
          alternateName: player.aliases?.length ? player.aliases.slice(0, 10) : undefined,
          sameAs: sameAs.length ? sameAs : undefined
        })
      }
    ]
  };
}

async function raceMeta(query, siteUrl, lang) {
  const t = texts(lang);
  const id = String(query.id || '').trim();
  const url = String(query.url || '').trim();
  let race = null;
  if (id && mongoose.Types.ObjectId.isValid(id)) {
    race = await Race.findById(id).select('-info').lean();
  } else if (url) {
    const racePath = url.replace(/^https?:\/\/racetime\.gg/i, '').replace(/^\/+/, '');
    race = await Race.findOne({ url: { $in: [racePath, `/${racePath}`] } }).select('-info').lean();
  }
  if (!race) return null;

  // A multiworld race: the games it was played with
  const multiworldGames = race.multiworld && race.games?.length
    ? await Game.find({ id: { $in: race.games } }).select('id name official randomizer').lean()
    : [];
  const [game, tournament] = await Promise.all([
    race.multiworld
      ? race.games?.length ? multiworldGames.find((g) => g.id === race.games[0]) || null : null
      : findGameForRaceCategory(race.category),
    race.tournamentId ? Tournament.findById(race.tournamentId).select('name').lean() : null
  ]);
  const gameName = race.multiworld
    ? multiworldRaceName((race.games || []).map((id) => gameLabel(multiworldGames.find((g) => g.id === id))), race.category)
    : gameLabel(game) || race.category;
  const goal = String(race.goal || '').trim() || 'Race';
  const matchup = String(race.matchPlayers || '').trim();
  const label = matchup ? `${matchup} (${goal})` : goal;
  const entrants = Array.isArray(race.entrants) ? race.entrants.length : 0;
  const day = race.startedAt ? new Date(race.startedAt).toISOString().slice(0, 10) : '';
  const parts = [fill(t.raceLead, { game: gameName }), `${label}, ${count(lang, 'entrants', entrants)}.`];
  if (day) parts.push(fill(t.raceStarted, { day }));
  if (tournament?.name) parts.push(fill(t.raceTournament, { name: tournament.name }));
  const description = parts.join(' ');
  const canonicalPath = `/races/${encodeURIComponent(String(race._id))}`;
  const image = coverUrl(game?.id);

  return {
    // Thousands of races share a goal: the day tells their pages apart
    title: fill(t.raceTitle, { label, game: gameName, day: day ? ` (${day})` : '' }),
    heading: gameName,
    description,
    canonicalPath,
    image,
    // What race-detail.js writes once loaded; the entrants by name, their
    // ranking and times left to it (and to the spoiler mode)
    fills: [
      String(race.goal || '').trim() && ['<p id="race-goal" class="race-goal"></p>', `<p id="race-goal" class="race-goal">${htmlEscape(String(race.goal).trim())}</p>`],
      entrants && ['<div id="race-entrants-count" class="info-value">-</div>', `<div id="race-entrants-count" class="info-value">${entrants}</div>`],
      tournament?.name && [
        /<div id="tournament-link" class="tournament-link-card">([\s\S]*?)<a id="tournament-name" href="#"><\/a>/,
        (match, lead) => `<div id="tournament-link" class="tournament-link-card" style="display:block;">${lead}<a id="tournament-name" href="${htmlEscape(localizedPath(lang, `/tournaments/${tournament._id}`))}">${htmlEscape(tournament.name)}</a>`
      ],
      ['<div id="participants-list"></div>', `<div id="participants-list">${renderLinks(playerLinks((race.entrants || []).map((entrant) => ({ userId: entrant.userId, name: entrant.userName }))), lang, 'page-links page-links-columns')}</div>`]
    ].filter(Boolean),
    jsonLd: [
      breadcrumb(siteUrl, [
        { name: t.crumbs.home, url: '/' },
        { name: t.crumbs.races, url: '/races' },
        { name: `${gameName} - ${label}`, url: canonicalPath }
      ], lang)
      // No Event: a race is not an event people attend, and Event markup on
      // thousands of races would be reported as invalid by search engines
    ]
  };
}

// <h1> of each detail page, filled by its script; the server writes the entity
// name in it so crawlers that skip JavaScript do not read "Loading..."
const DETAIL_HEADING_IDS = {
  '/game-detail.html': 'game-meta',
  '/tournament-detail.html': 'tournament-title',
  '/player-detail.html': 'player-name',
  '/race-detail.html': 'race-game'
};

const DETAIL_RESOLVERS = {
  '/game-detail.html': gameMeta,
  '/tournament-detail.html': tournamentMeta,
  '/player-detail.html': playerMeta,
  '/race-detail.html': raceMeta
};

function websiteSchema(siteUrl, lang) {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Randomizer',
      url: `${siteUrl}/`,
      inLanguage: LANGUAGES,
      potentialAction: {
        '@type': 'SearchAction',
        target: `${siteUrl}${localizedPath(lang, '/search')}?q={search_term_string}`,
        'query-input': 'required name=search_term_string'
      }
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'Randomizer',
      url: `${siteUrl}/`,
      logo: `${siteUrl}${DEFAULT_IMAGE_PATH}`
    }
  ];
}

function readTemplate(file) {
  if (process.env.NODE_ENV === 'production' && templateCache.has(file)) {
    return templateCache.get(file);
  }
  const html = fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8');
  templateCache.set(file, html);
  return html;
}

function renderHead(meta, siteUrl, lang, titleAttrs = '') {
  const canonical = `${siteUrl}${localizedPath(lang, meta.canonicalPath)}`;
  const indexable = !String(meta.robots || '').includes('noindex');
  const image = absoluteUrl(siteUrl, meta.image) || `${siteUrl}${DEFAULT_IMAGE_PATH}`;
  const title = htmlEscape(meta.title);
  const description = htmlEscape(normalizeDescription(meta.description));
  const lines = [
    `<title${titleAttrs}>${title}</title>`,
    `<meta name="description" content="${description}">`,
    `<meta name="robots" content="${htmlEscape(meta.robots || 'index,follow')}">`,
    `<link rel="canonical" href="${htmlEscape(canonical)}">`,
    `<meta property="og:type" content="${htmlEscape(meta.ogType || 'website')}">`,
    '<meta property="og:site_name" content="Randomizer">',
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta property="og:url" content="${htmlEscape(canonical)}">`,
    `<meta property="og:image" content="${htmlEscape(image)}">`,
    `<meta property="og:image:alt" content="${title}">`,
    `<meta property="og:locale" content="${texts(lang).locale}">`,
    ...LANGUAGES.filter((other) => other !== lang).map((other) => `<meta property="og:locale:alternate" content="${texts(other).locale}">`),
    // Covers are small and vertical, the logo square: a large card would crop them.
    '<meta name="twitter:card" content="summary">',
    `<meta name="twitter:title" content="${title}">`,
    `<meta name="twitter:description" content="${description}">`,
    `<meta name="twitter:image" content="${htmlEscape(image)}">`
  ];
  // The same page in every language; English, without prefix, for the others
  if (indexable) {
    for (const other of LANGUAGES) {
      lines.push(`<link rel="alternate" hreflang="${other}" href="${htmlEscape(`${siteUrl}${localizedPath(other, meta.canonicalPath)}`)}">`);
    }
    lines.push(`<link rel="alternate" hreflang="x-default" href="${htmlEscape(`${siteUrl}${meta.canonicalPath}`)}">`);
  }
  if (meta.jsonLd) {
    lines.push(`<script type="application/ld+json" id="seo-structured-data">${jsonLdEscape(meta.jsonLd)}</script>`);
  }
  return lines.join('\n  ');
}

// Returns { status, html } for a public page (a route from helpers/site-routes.js),
// or null when it is not one.
async function renderPage(route, siteUrl) {
  const { file } = route;
  const lang = route.lang || 'en';
  const query = route.params || {};
  if (!PAGE_FILES.includes(file)) return null;

  const [title, description] = texts(lang).pages[file];
  let meta = { title, description, robots: PAGE_ROBOTS[file], canonicalPath: route.path };
  let status = 200;
  let specific = false;

  if (file === '/index.html') {
    meta.jsonLd = websiteSchema(siteUrl, lang);
  }

  const resolver = DETAIL_RESOLVERS[file];
  if (resolver) {
    const hasParams = ['id', 'name', 'url'].some((key) => query[key]);
    let detail;
    try {
      detail = hasParams ? await resolver(query, siteUrl, lang) : null;
    } catch (error) {
      console.error(`SEO lookup failed for ${file}:`, error.message);
      detail = undefined; // lookup error: serve the generic page, do not claim a 404
    }
    if (detail) {
      meta = { ...meta, ...detail };
      specific = true;
    } else if (detail === null) {
      // Missing or unknown entity: tell crawlers instead of indexing an empty shell.
      status = hasParams ? 404 : 200;
      meta.robots = 'noindex,follow';
    }
  }

  // The rendered head carries its own robots tag.
  let html = readTemplate(file).replace(/\n[ \t]*<meta name="robots"[^>]*>/i, '');
  html = html.replace(/<title([^>]*)>[\s\S]*?<\/title>/i, (match, attrs) => (
    // An entity title must not be reset to the generic translated one by i18n.js,
    // but other attributes (the id the page scripts look up) are kept.
    renderHead(meta, siteUrl, lang, specific ? attrs.replace(/\s+data-i18n-page-title="[^"]*"/i, '') : attrs)
  ));
  // The language of the address; i18n.js and seo.js leave the server's title
  // alone while the page shows that language
  html = html.replace(/<html([^>]*)>/i, (match, attrs) => (
    `<html${attrs.replace(/\s+lang="[^"]*"/i, '')} lang="${lang}" data-seo-lang="${lang}">`
  ));
  if (specific && meta.heading && DETAIL_HEADING_IDS[file]) {
    const headingRe = new RegExp(`<h1([^>]*\\sid="${DETAIL_HEADING_IDS[file]}"[^>]*)>[\\s\\S]*?<\\/h1>`, 'i');
    html = html.replace(headingRe, (match, attrs) => (
      // Without data-i18n, the translations do not put "Loading..." back
      `<h1${attrs.replace(/\s+data-i18n="[^"]*"/i, '')}>${htmlEscape(meta.heading)}</h1>`
    ));
  }
  // The cover is the largest image of a game page: it loads with the HTML,
  // first, instead of after the API call of game-detail.js
  if (specific && file === '/game-detail.html' && meta.image) {
    html = html.replace(/<img id="game-poster" alt=""/i, () => (
      `<img id="game-poster" src="${htmlEscape(meta.image)}" alt="${htmlEscape(meta.heading)}" width="256" height="360" fetchpriority="high"`
    ));
  }
  // The history, as the page scripts show it once loaded
  if (specific && file === '/game-detail.html' && meta.historyHtml) {
    html = html.replace('<div id="history-content"></div>', () => `<div id="history-content">${meta.historyHtml}</div>`);
  }
  if (specific && meta.tabs) html = renderTabs(html, meta.tabs);
  // The latest tournaments of the game, in the list game-detail.js fills afterwards
  if (specific && file === '/game-detail.html' && meta.tournamentsHtml) {
    html = html.replace('<div id="game-tournaments" class="card-list"></div>', () => `<div id="game-tournaments" class="card-list">${meta.tournamentsHtml}</div>`);
  }
  // Without scripts the grid of the games list stays empty: the games as links
  if (file === '/games.html') {
    const games = cachedGamesWithStats();
    const links = games ? renderLinks(gameLinks(games, await historyIds()), lang, 'page-links page-links-columns') : '';
    if (links) html = html.replace('<div id="games-grid"></div>', () => `<div id="games-grid"></div>\n        <noscript>${links}</noscript>`);
  }
  if (file === '/players.html') {
    const list = cachedPlayersList();
    if (list && !playersPageLinks.has(list)) playersPageLinks.set(list, recentPlayerLinks(list.players));
    const links = list ? renderLinks(playersPageLinks.get(list), lang, 'page-links page-links-columns') : '';
    if (links) html = html.replace('<div id="players-list"></div>', () => `<div id="players-list"></div>\n        <noscript>${links}</noscript>`);
  }
  // Parts of the page its entity fills in the HTML itself
  if (specific) {
    for (const [target, replacement] of meta.fills || []) {
      html = html.replace(target, typeof replacement === 'function' ? replacement : () => replacement);
    }
  }
  if (specific) {
    // Tells seo.js the head already describes this entity.
    html = html.replace(/<html([^>]*)>/i, '<html$1 data-seo-ssr="1">');
  }

  return { status, html };
}

module.exports = {
  renderPage,
  renderHistory,
  renderGameActions,
  renderGameFigures,
  renderSeries,
  renderTabs,
  gameTitle,
  gameLinks,
  renderLinks,
  playerLinks,
  recentPlayerLinks,
  plainText,
  tournamentTitle
};
