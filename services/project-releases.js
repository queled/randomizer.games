/**
 * Releases of the projects the game pages link to (GitHub, GitLab, GameBanana,
 * Nexus Mods), without any key:
 * - the "latest release" line that ends a game's History tab (Game.latestReleases);
 * - the signals that a history has something to add (helpers/history-signals.js).
 *
 * GitHub: the releases.atom feed is outside the API's quota, but the date of an
 * entry is its last edit, not its publication. The feed only tells that a project
 * moved; the API (60 requests an hour without a token) then gives the real dates.
 */

const { removeTags } = require('../helpers/remove-tags');

const USER_AGENT = 'randomizer-games-releases';
const NOTES_MAX = 3000;
// Releases kept with their notes; the older ones only serve to compare versions
const WITH_NOTES = 10;
const TIMEOUT = 30000;

// The Archipelago core: its releases say nothing of one world
const IGNORED_PROJECTS = new Set(['github.com/archipelagomw/archipelago']);

const GITHUB_RE = /^https?:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)/i;
// gitlab.com/<group>[/<subgroup>…]/<project>, up to "/-/"
const GITLAB_RE = /^https?:\/\/(?:www\.)?gitlab\.com\/((?:[^/?#-][^/?#]*\/)+[^/?#]+?)(?:\.git)?(?:\/-\/|[?#]|\/?$)/i;
const GAMEBANANA_RE = /^https?:\/\/(?:www\.)?gamebanana\.com\/mods\/(\d+)/i;
const NEXUS_RE = /^https?:\/\/(?:www\.)?nexusmods\.com\/(?:games\/)?([a-z0-9]+)\/mods\/(\d+)/i;

/** The project a link points to: { host, key, name }, or null when its releases cannot be read */
function projectOf(url) {
  const link = String(url || '').trim();
  let m;
  if ((m = link.match(GITHUB_RE))) {
    const name = `${m[1]}/${m[2].replace(/\.git$/i, '')}`;
    const key = `github.com/${name.toLowerCase()}`;
    return IGNORED_PROJECTS.has(key) ? null : { host: 'github', key, name };
  }
  if ((m = link.match(GITLAB_RE))) return { host: 'gitlab', key: `gitlab.com/${m[1].toLowerCase()}`, name: m[1] };
  if ((m = link.match(GAMEBANANA_RE))) return { host: 'gamebanana', key: `gamebanana.com/mods/${m[1]}`, name: m[1] };
  if ((m = link.match(NEXUS_RE))) return { host: 'nexus', key: `nexusmods.com/${m[1].toLowerCase()}/mods/${m[2]}`, name: `${m[1].toLowerCase()}/${m[2]}` };
  return null;
}

/** The randomizer's own links of a game: its official site and its sites still alive */
function siteLinks(resources = {}) {
  const sites = (resources.sites || []).filter(site => site?.url && !site.isObsolete);
  const official = resources.officialSite?.url;
  if (official && !sites.some(site => site.url === official)) sites.unshift(resources.officialSite);
  return sites;
}

/** The projects of a game's own links, each once */
function gameProjects(game) {
  const projects = new Map();
  for (const { url } of siteLinks(game.resources)) {
    const project = projectOf(url);
    if (project && !projects.has(project.key)) projects.set(project.key, project);
  }
  return [...projects.values()];
}

// ==================== Versions ====================

const VERSION_RE = /(?<![\d.])((?<![a-z])v)?(\d+)\.(\d+)(?:\.(\d+))?(?:\.\d+)*[a-z]?(?:[-_ .]?(?:alpha|beta|rc|pre|dev|hotfix|patch)(?:[-_ .]?\d+)?)*(?![a-z])/i;
const WHOLE_NUMBER_RE = /^(?:v|version|release)?[ ._-]*(\d{1,3})$/i;
const PRERELEASE_RE = /(?:^|[^a-z])(?:alpha|beta|rc|pre|prerelease|dev|nightly|test)(?=$|[^a-z])/i;
// Tags that move along or save a state: no version to show
const MOVING_TAG_RE = /^(?:latest|nightly|continuous|backup|snapshot|ci|dev|main|master|test)(?:$|[^a-z])/i;

/**
 * The version a tag or title holds: { label, parts, stream }, or null.
 * `stream` is what comes before the number: a repository that hosts several games
 * tags "moon-v1.2" and "sun-v3.0", versions that must not be compared.
 */
function versionOf(text) {
  const value = String(text || '').trim();
  const m = value.match(VERSION_RE);
  if (m) {
    const stream = value.slice(0, m.index).toLowerCase()
      .replace(/(?:^|[^a-z])(?:v|ver|version|release|releases|beta|alpha)(?=$|[^a-z])/g, ' ')
      .replace(/[^a-z0-9]+/g, '')
      .replace(/^v$/, '');
    return { label: m[0], parts: [Number(m[2]), Number(m[3]), Number(m[4] || 0)], stream };
  }
  const whole = value.match(WHOLE_NUMBER_RE);
  return whole ? { label: value, parts: [Number(whole[1]), 0, 0], stream: '' } : null;
}

// Tags dated 2030.01.15: a new year is not a new major version
const isCalendar = parts => parts[0] >= 1900;

function compareParts(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** The version of a release, read from its tag, else from its title */
function releaseVersion(release) {
  return versionOf(release.tag) || versionOf(release.title);
}

const isPrerelease = release => Boolean(release.prerelease) || PRERELEASE_RE.test(`${release.tag || ''} ${release.title || ''}`);

const normalize = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

function gameNames(game) {
  return [...new Set([game.id, game.name, game.official?.name, game.randomizer?.shortName, game.randomizer?.tinyName].map(normalize))].filter(Boolean);
}

// Does a release name the game? Short names must be the whole stream ("mm2" is not in "mm23-v1")
function namesGame(release, names) {
  const stream = releaseVersion(release)?.stream || '';
  const text = normalize(`${release.tag || ''} ${release.title || ''}`);
  return names.some(name => name === stream || (name.length >= 6 && text.includes(name)));
}

// Parts of one randomizer, not other games: "client-v1.2" and "apworld-v1.0"
const COMPONENT_RE = /randomi[sz]er|rando|archipelago|apworld|client|server|patcher|launcher|plugin|tracker|mod|ap/g;

/**
 * The releases of a project that concern a game. When its tags carry the names of
 * several games, or when several games link to the same Archipelago fork, only the
 * releases that name this one count, none when no release does. A randomizer made
 * for several games has one version for all of them.
 */
function releasesForGame(project, game) {
  const releases = (project.releases || []).filter(release => !MOVING_TAG_RE.test(release.tag || ''));
  const stream = release => (releaseVersion(release)?.stream || '').replace(COMPONENT_RE, '');
  const shared = (project.games || []).length > 1;
  const names = gameNames(game);
  if (releases.some(release => namesGame(release, names))) {
    return releases.filter(release => namesGame(release, names) || (!shared && !stream(release)));
  }
  const streams = new Set(releases.map(stream).filter(Boolean));
  const severalGames = shared ? streams.size > 0 || /archipelago/i.test(project.key) : streams.size > 1;
  return severalGames ? [] : releases;
}

/** The release to show as a project's latest: the last stable one, a pre-release if there is no other */
function latestRelease(releases) {
  const dated = releases
    .filter(release => release.publishedAt && releaseVersion(release))
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  return dated.find(release => !isPrerelease(release)) || dated[0] || null;
}

/** What Game.latestReleases keeps: the latest release of each project of the game, newest first */
function latestReleases(game, projects) {
  return projects
    .map(project => {
      const release = latestRelease(releasesForGame(project, game));
      return release && {
        project: project.name,
        version: releaseVersion(release).label,
        publishedAt: new Date(release.publishedAt),
        url: release.url
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.publishedAt - a.publishedAt);
}

// ==================== Hosts ====================

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', amp: '&' };
const decodeEntities = text => String(text || '').replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) => {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
  if (code !== null) return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  return ENTITIES[name.toLowerCase()] ?? all;
});

/**
 * What a releases.atom feed shows, as one string that changes when a release is
 * added, edited or removed.
 */
function feedSignature(xml) {
  return [...String(xml || '').matchAll(/<entry>([\s\S]*?)<\/entry>/g)]
    .map(([, entry]) => `${decodeEntities(entry.match(/<id>([^<]*)<\/id>/)?.[1]).split('/').slice(2).join('/')}@${entry.match(/<updated>([^<]*)/)?.[1] || ''}`)
    .join('|');
}

const plainText = html => decodeEntities(removeTags(String(html || '').replace(/<br\s*\/?>|<\/(?:p|li|div|h\d)>/gi, '\n'))).replace(/\n{3,}/g, '\n\n').trim();

const newestFirst = releases => releases
  .filter(release => release.publishedAt)
  .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt))
  .map((release, i) => ({ ...release, notes: i < WITH_NOTES && release.notes ? release.notes.slice(0, NOTES_MAX) : undefined }));

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { 'User-Agent': USER_AGENT, ...options.headers }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!response.ok) throw Object.assign(new Error(`${new URL(url).hostname} : HTTP ${response.status}`), { status: response.status });
  return response;
}

const readGithubFeed = async project => feedSignature(await (await request(`https://${project.key}/releases.atom`)).text());

/** api.remaining follows the quota: under 3 requests left, code 'QUOTA' */
async function readGithubReleases(project, api, token = process.env.GITHUB_TOKEN) {
  if (api.remaining < 3) throw Object.assign(new Error('quota de l’API GitHub atteint'), { code: 'QUOTA' });
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`https://api.github.com/repos/${project.key.slice('github.com/'.length)}/releases?per_page=100`, {
    headers: { 'User-Agent': USER_AGENT, ...headers }, signal: AbortSignal.timeout(TIMEOUT)
  });
  api.remaining = Number(response.headers.get('x-ratelimit-remaining') ?? api.remaining - 1);
  if ((response.status === 403 || response.status === 429) && api.remaining === 0) throw Object.assign(new Error('quota de l’API GitHub atteint'), { code: 'QUOTA' });
  if (!response.ok) throw Object.assign(new Error(`api.github.com : HTTP ${response.status}`), { status: response.status });
  const list = await response.json();
  // A repository that moved answers under its new name, which its releases carry
  const moved = list[0]?.html_url?.match(GITHUB_RE);
  return {
    name: moved ? `${moved[1]}/${moved[2]}` : project.name,
    releases: newestFirst(list.filter(r => !r.draft).map(r => ({
      tag: r.tag_name, title: r.name || undefined, publishedAt: r.published_at, prerelease: r.prerelease || undefined, url: r.html_url, notes: r.body || undefined
    })))
  };
}

async function readGitlab(project) {
  const path = project.key.slice('gitlab.com/'.length);
  const list = await (await request(`https://gitlab.com/api/v4/projects/${encodeURIComponent(path)}/releases?per_page=100`)).json();
  return {
    name: project.name,
    releases: newestFirst(list.filter(r => !r.upcoming_release).map(r => ({
      tag: r.tag_name, title: r.name || undefined, publishedAt: r.released_at,
      url: r._links?.self || `https://gitlab.com/${path}/-/releases`, notes: r.description || undefined
    })))
  };
}

// GameBanana answers an empty page now and then: asked again, then left for the next day
async function gamebananaJson(path) {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
    const text = await (await request(`https://gamebanana.com/apiv11/${path}`)).text();
    if (text.trim()) return JSON.parse(text);
  }
  throw new Error('gamebanana.com : réponse vide');
}

const seconds = value => (value ? new Date(value * 1000).toISOString() : null);

async function readGamebanana(project) {
  const id = project.key.split('/').pop();
  const mod = await gamebananaJson(`Mod/${id}/ProfilePage`);
  const url = `https://gamebanana.com/mods/${id}`;
  const updates = (await gamebananaJson(`Mod/${id}/Updates?_nPage=1&_nPerpage=20`))._aRecords || [];
  const releases = updates.map(u => ({
    tag: u._sVersion || u._sName, title: u._sName, publishedAt: seconds(u._tsDateAdded), url,
    notes: [plainText(u._sText), ...(u._aChangeLog || []).map(c => `- ${c.cat ? `${c.cat}: ` : ''}${c.text}`)].filter(Boolean).join('\n') || undefined
  }));
  // The current version, when no update of the mod announces it
  const current = versionOf(mod._sVersion);
  if (current && !releases.some(r => { const v = releaseVersion(r); return v && !compareParts(v.parts, current.parts); })) {
    releases.push({ tag: mod._sVersion, publishedAt: seconds(mod._tsDateUpdated || mod._tsDateAdded), url });
  }
  return { name: mod._sName, createdAt: seconds(mod._tsDateAdded), description: plainText(mod._sText).slice(0, NOTES_MAX) || undefined, releases: newestFirst(releases) };
}

async function nexusQuery(query, variables) {
  const body = await (await request('https://api.nexusmods.com/v2/graphql', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables })
  })).json();
  if (body.errors?.length) throw new Error(`nexusmods.com : ${body.errors[0].message}`);
  return body.data;
}

async function readNexus(project) {
  const [, gameDomain, , modId] = project.key.split('/');
  const { legacyModsByDomain } = await nexusQuery(
    'query($ids: [CompositeDomainWithIdInput!]!) { legacyModsByDomain(ids: $ids) { nodes { name gameId createdAt } } }',
    { ids: [{ gameDomain, modId: Number(modId) }] }
  );
  const mod = legacyModsByDomain?.nodes?.[0];
  if (!mod) throw new Error('nexusmods.com : mod introuvable');
  const { modFiles } = await nexusQuery('query($modId: ID!, $gameId: ID!) { modFiles(modId: $modId, gameId: $gameId) { version date category } }', { modId, gameId: String(mod.gameId) });
  // The mod itself, not its optional files; an update moves the previous file to OLD_VERSION
  const files = modFiles.filter(f => ['MAIN', 'UPDATE', 'OLD_VERSION', 'ARCHIVED'].includes(f.category) && f.version);
  const versions = new Map();
  for (const f of files.sort((a, b) => a.date - b.date)) if (!versions.has(f.version)) versions.set(f.version, f);
  return {
    name: mod.name,
    createdAt: mod.createdAt,
    releases: newestFirst([...versions.values()].map(f => ({ tag: f.version, publishedAt: seconds(f.date), url: `https://www.${project.key}` })))
  };
}

const READERS = { github: readGithubReleases, gitlab: readGitlab, gamebanana: readGamebanana, nexus: readNexus };

module.exports = {
  projectOf, siteLinks, gameProjects,
  versionOf, releaseVersion, compareParts, isCalendar, isPrerelease,
  releasesForGame, latestRelease, latestReleases,
  feedSignature, readGithubFeed, READERS
};
