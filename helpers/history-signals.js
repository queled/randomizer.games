/**
 * Has a game's history (public/data/history/<id>.json) something to add since it
 * was last reviewed? Pure functions, run on the server by
 * `history-candidates.js --dossiers`; the weekly scheduled task then reviews the
 * games that come out first.
 *
 * Only what can be a milestone counts: a new major version, a first release, a
 * randomizer the history does not know, a first tournament. Minor versions wait
 * until the history is old enough, so a game is not rewritten every month.
 */
const {
  projectOf, siteLinks, releaseVersion, compareParts, isCalendar, isPrerelease, releasesForGame
} = require('../services/project-releases');

const DAY = 24 * 3600 * 1000;
// A minor version alone: reviewed after 3 months when its notes are long, 6 otherwise
const BIG_MINOR_DAYS = 90;
const MINOR_DAYS = 180;
const BIG_NOTES = 1500;

// Texts bound to age: the latest release is a line the site keeps up to date by itself
const STALE_RE = /(?:la|le) plus récente? (?:version )?(?:au|en) |derni[eè]res? versions? (?:au|en date)|\b(?:latest|most recent)\b[^.;]{0,40}\bas of\b|\bas of (?:January|February|March|April|May|June|July|August|September|October|November|December) \d/i;
const LATEST_TITLE_RE = /^(?:dernières? versions?|versions? actuelles?|latest (?:release|version)s?)$/i;

// Files to download, discussion threads and sites closed to automated reading:
// nothing there to date a milestone from
const UNREADABLE_HOSTS = /^(?:discord\.(?:gg|com)|discordapp\.com|cdn\.discordapp\.com|drive\.google\.com|docs\.google\.com|dropbox\.com|mediafire\.com|mega\.nz|racetime\.gg|archipelago\.miraheze\.org|romhacking\.net|[a-z0-9-]+\.itch\.io)(?:\/|$)/;

/** A link in the form links are compared in: its project, else its address */
function linkKey(url) {
  const project = projectOf(url);
  if (project) return project.key;
  return String(url || '').trim().toLowerCase().replace(/^https?:\/\/(?:www\.)?/, '').replace(/#.*$/, '').replace(/\/+$/, '');
}

const texts = value => (typeof value === 'string' ? [value] : Object.values(value || {}));
const historyTexts = history => [
  ...texts(history.intro),
  ...(history.events || []).flatMap(event => [...texts(event.date), ...texts(event.title), ...texts(event.text)])
];

/** Texts of a history that go stale by themselves ("the latest as of...") */
function staleTexts(history) {
  return [
    ...(history.events || []).filter(event => texts(event.title).some(title => LATEST_TITLE_RE.test(title.trim()))).map(event => texts(event.title)[0]),
    ...historyTexts(history).filter(text => STALE_RE.test(text))
  ];
}

// Events of one year: 2, or 4 in the long history of a game with many races and tournaments
const YEAR_MAX = 2;
const LONG_HISTORY = 8;
const LONG_YEAR_MAX = 4;

/** Years with more events than a timeline should give them: [{ year, count, max }] */
function crowdedYears(history) {
  const events = history.events || [];
  const perYear = new Map();
  for (const event of events) {
    // "Décembre 2026", "2023-2024": the year the event ends in
    const year = texts(event.date)[0]?.match(/\b(?:19|20)\d{2}\b/g)?.at(-1);
    if (year) perYear.set(year, (perYear.get(year) || 0) + 1);
  }
  const max = events.length >= LONG_HISTORY ? LONG_YEAR_MAX : YEAR_MAX;
  return [...perYear].filter(([, count]) => count > max).map(([year, count]) => ({ year, count, max }));
}

/**
 * Links of the game to a randomizer its history does not cite: [{ key, url, name }].
 * A page of a cited site is cited, and so is a repository cited under its new name.
 * A deleted repository has nothing left to tell.
 */
function uncitedLinks(game, history, projects = []) {
  const cited = (history.sources || []).map(source => linkKey(source.url));
  const renamed = new Map(projects.filter(p => p.host === 'github').map(p => [p.key, `github.com/${String(p.name).toLowerCase()}`]));
  const deleted = new Set(projects.filter(p => /HTTP 404/.test(p.error || '')).map(p => p.key));
  const isCited = key => cited.some(other => other === key || other.startsWith(`${key}/`) || (other.includes('/') && key.startsWith(`${other}/`)));
  const links = new Map();
  for (const { url, name } of siteLinks(game.resources)) {
    const key = linkKey(url);
    if (deleted.has(key) || isCited(key) || (renamed.has(key) && isCited(renamed.get(key)))) continue;
    if (!UNREADABLE_HOSTS.test(key) && !links.has(key)) links.set(key, { key, url, name });
  }
  return [...links.values()];
}

// Versions a history writes out ("la version 1.3.3"), for projects whose older releases are unknown
function citedVersions(history) {
  return [...historyTexts(history).join('\n').matchAll(/(?<![\d.,])v?(\d{1,3})\.(\d{1,3})(?:\.(\d{1,3}))?(?![\d%])/gi)]
    .map(m => [Number(m[1]), Number(m[2]), Number(m[3] || 0)]);
}

const highest = list => list.reduce((max, parts) => (!max || compareParts(parts, max) > 0 ? parts : max), null);

/**
 * What a project released since the last review: { type, releases }, or null.
 * Versions are compared within one series of tags (versionOf().stream).
 */
function releaseSignal(project, game, history, reviewedAt, now) {
  const all = releasesForGame(project, game)
    .filter(release => !isPrerelease(release))
    .map(release => ({ release, version: releaseVersion(release), date: new Date(release.publishedAt) }))
    .filter(({ version }) => version && !isCalendar(version.parts));
  const recent = all.filter(({ date }) => date > reviewedAt);
  if (!recent.length) return null;
  const releases = recent.map(({ release }) => release);
  const cited = citedVersions(history);
  if (recent.length === all.length && !cited.length) return { type: 'first-release', project, releases };

  let minor = false;
  for (const stream of new Set(recent.map(({ version }) => version.stream))) {
    const versions = list => list.filter(({ version }) => version.stream === stream).map(({ version }) => version.parts);
    const before = highest(versions(all.filter(({ date }) => date <= reviewedAt))) || (stream ? null : highest(cited));
    const after = highest(versions(recent));
    if (!before || compareParts(after, before) <= 0) continue;
    if (after[0] > before[0]) {
      if (!cited.some(parts => parts[0] === after[0])) return { type: 'major-version', project, from: before.join('.'), to: after.join('.'), releases };
    } else if (after[1] > before[1]) minor = true;
  }
  const age = (now - reviewedAt) / DAY;
  const longest = Math.max(...releases.map(release => (release.notes || '').length));
  if (minor && age >= (longest >= BIG_NOTES ? BIG_MINOR_DAYS : MINOR_DAYS)) return { type: 'minor-versions', project, releases };
  return null;
}

const SCORES = {
  'major-version': 100,
  'new-randomizer': 80,
  'first-release': 70,
  'first-tournament': 70,
  'minor-versions': 30,
  'uncited-randomizer': 20,
  'stale-text': 15,
  'crowded-year': 10
};

/**
 * Why a history deserves a review: [{ type, score, ... }], strongest first.
 *   review          { reviewed, links } of data/history-reviews.json
 *   projects        the game's projects, with their releases
 *   firstTournament { name, startDate, url } of its first tournament, if any
 */
function historySignals({ game, history, review, projects = [], firstTournament, now = new Date() }) {
  const reviewedAt = new Date(review.reviewed);
  const signals = projects.map(project => releaseSignal(project, game, history, reviewedAt, now)).filter(Boolean);

  // Links seen at the last review and left out of the history on purpose stay out
  const known = new Set(review.links || []);
  const uncited = uncitedLinks(game, history, projects).filter(link => !known.has(link.key));
  if (uncited.length) {
    // rando-list dates its entries: a change after the review is a new randomizer or version
    const updated = game.randomizer?.updatedDate && new Date(game.randomizer.updatedDate) > reviewedAt;
    signals.push({ type: updated ? 'new-randomizer' : 'uncited-randomizer', links: uncited });
  }
  if (firstTournament?.startDate && new Date(firstTournament.startDate) > reviewedAt && new Date(firstTournament.startDate) <= now) {
    signals.push({ type: 'first-tournament', tournament: firstTournament });
  }
  const stale = staleTexts(history);
  if (stale.length) signals.push({ type: 'stale-text', texts: stale });
  const crowded = crowdedYears(history);
  if (crowded.length) signals.push({ type: 'crowded-year', years: crowded });

  return signals.map(signal => ({ ...signal, score: SCORES[signal.type] })).sort((a, b) => b.score - a.score);
}

/** Order of the games to review: strongest signal, then the most signals, then the oldest review */
function compareCandidates(a, b) {
  return b.signals[0].score - a.signals[0].score ||
    b.signals.reduce((sum, s) => sum + s.score, 0) - a.signals.reduce((sum, s) => sum + s.score, 0) ||
    new Date(a.reviewed) - new Date(b.reviewed);
}

module.exports = { linkKey, uncitedLinks, staleTexts, crowdedYears, historySignals, compareCandidates, SCORES };
