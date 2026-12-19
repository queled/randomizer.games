#!/usr/bin/env node
/**
 * Games of the site that have no history yet (public/data/history/<id>.json)
 * and are not in data/history-skipped.json, oldest first, with what is known
 * of them: names, links, origin. Read from the public API, so it needs no
 * database: the weekly scheduled task that writes the histories runs it.
 *
 * Its cloud session cannot reach api.github.com, so the server gathers what
 * GitHub and GitLab say of the next games' repositories (creation date,
 * releases, README) once a day (--dossiers, cron task history-dossiers) into a
 * static file of the site; the list attaches it to each game ("repos").
 *
 * Usage:
 *   node scripts/history-candidates.js             # JSON, 15 games at most
 *   node scripts/history-candidates.js --limit 5
 *   node scripts/history-candidates.js --count     # how many are waiting
 *   node scripts/history-candidates.js --dossiers --out public/data/history-dossiers.json
 */

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const SITE = process.env.SITE_URL_FOR_HISTORY || 'https://randomizer.games';
const API = `${SITE}/api/games`;
const DOSSIERS_URL = `${SITE}/data/history-dossiers.json`;
const ROOT = path.join(__dirname, '..');
const HISTORY_DIR = path.join(ROOT, 'public', 'data', 'history');
const SKIPPED = path.join(ROOT, 'data', 'history-skipped.json');
// Games given a dossier: a little more than one weekly batch
const DOSSIER_GAMES = 12;
const README_MAX = 12000;
const RELEASE_NOTES_MAX = 600;
// The Archipelago core: its releases say nothing of one world
const IGNORED_REPOS = new Set(['archipelagomw/archipelago']);
const REPO_RE = /^https?:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)/i;
// gitlab.com/<group>[/<subgroup>…]/<project>, up to "/-/"
const GITLAB_RE = /^https?:\/\/(?:www\.)?gitlab\.com\/((?:[^/?#-][^/?#]*\/)+[^/?#]+?)(?:\.git)?(?:\/-\/|[?#]|\/?$)/i;

function pending(games, historyIds, skippedIds) {
  return games
    .filter(game => game.enabled !== false)
    .filter(game => !historyIds.has(game.id.toLowerCase()) && !skippedIds.has(game.id))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id));
}

function describe(game) {
  const r = game.resources || {};
  const links = [
    r.officialSite?.url && { kind: 'officialSite', url: r.officialSite.url },
    ...['sites', 'trackers', 'guides', 'other'].flatMap(kind => (r[kind] || []).map(link => ({ kind, url: link.url, name: link.name, source: link.source })))
  ].filter(Boolean).filter((link, i, all) => all.findIndex(o => o.url === link.url) === i);
  const i = game.integrations || {};
  return {
    id: game.id,
    name: game.name,
    officialName: game.official?.name,
    releaseYear: game.official?.releaseYear,
    origin: game.source?.origin,
    createdAt: game.createdAt,
    randoListNames: [i.randoList?.gameName, ...(i.randoList?.gameNames || [])].filter(Boolean),
    apworldNames: i.apworld?.gameNames || [],
    archipelagoWorld: i.archipelago?.enabled ? i.archipelago.gameName : undefined,
    racetime: i.racetime?.gameSlug || undefined,
    links,
    page: `${SITE}/games/${game.id}`
  };
}

// GitHub repositories ("owner/repo") a game's links point to
function githubRepos(links) {
  const repos = [];
  for (const { url } of links) {
    const m = String(url || '').match(REPO_RE);
    if (!m) continue;
    const repo = `${m[1]}/${m[2].replace(/\.git$/, '')}`;
    if (IGNORED_REPOS.has(repo.toLowerCase()) || repos.some(r => r.toLowerCase() === repo.toLowerCase())) continue;
    repos.push(repo);
  }
  return repos;
}

// GitLab projects ("group/project") a game's links point to
function gitlabRepos(links) {
  const repos = [];
  for (const { url } of links) {
    const m = String(url || '').match(GITLAB_RE);
    if (m && !repos.some(r => r.toLowerCase() === m[1].toLowerCase())) repos.push(m[1]);
  }
  return repos;
}

// Every repository of a game: [{ host, repo }]
const gameRepos = links => [
  ...githubRepos(links).map(repo => ({ host: 'github', repo })),
  ...gitlabRepos(links).map(repo => ({ host: 'gitlab', repo }))
];

function readLocal() {
  const historyIds = new Set(fs.readdirSync(HISTORY_DIR).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5).toLowerCase()));
  const skippedIds = new Set(Object.keys(JSON.parse(fs.readFileSync(SKIPPED, 'utf8')).games || {}));
  return { historyIds, skippedIds };
}

async function fetchGames() {
  const response = await fetch(API);
  if (!response.ok) throw new Error(`${API} : HTTP ${response.status}`);
  return (await response.json()).games;
}

/**
 * What GitHub says of a repository: { repo, createdAt, pushedAt, description,
 * license, archived, fork, parent, releases, readme } or { repo, error }.
 * api.remaining tracks the rate limit: under 3 requests left, nothing more is asked.
 */
async function githubDossier(repo, api) {
  return { host: 'github', ...(await githubData(repo, api)) };
}

async function githubData(repo, api) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'randomizer-games-history' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const get = async url => {
    if (api.remaining < 3) throw new Error('quota de l’API GitHub atteint, à reprendre au prochain passage');
    const response = await fetch(`https://api.github.com/${url}`, { headers });
    api.remaining = Number(response.headers.get('x-ratelimit-remaining') ?? api.remaining - 1);
    if (!response.ok) throw new Error(`api.github.com/${url} : HTTP ${response.status}`);
    return response.json();
  };
  try {
    const meta = await get(`repos/${repo}`);
    const releases = await get(`repos/${repo}/releases?per_page=100`);
    let readme = null;
    const raw = await fetch(`https://raw.githubusercontent.com/${meta.full_name}/${meta.default_branch}/README.md`);
    if (raw.ok) readme = (await raw.text()).slice(0, README_MAX);
    return {
      repo: meta.full_name,
      url: meta.html_url,
      createdAt: meta.created_at,
      pushedAt: meta.pushed_at,
      description: meta.description,
      license: meta.license?.spdx_id || null,
      archived: meta.archived,
      fork: meta.fork,
      parent: meta.parent?.full_name,
      releases: releases.map(r => ({
        tag: r.tag_name,
        name: r.name,
        publishedAt: r.published_at,
        prerelease: r.prerelease,
        notes: r.body ? r.body.slice(0, RELEASE_NOTES_MAX) : null
      })),
      readme
    };
  } catch (error) {
    return { repo, error: error.message };
  }
}

// What GitLab says of a project (public API, no key)
async function gitlabDossier(repo) {
  const get = async url => {
    const response = await fetch(`https://gitlab.com/api/v4/projects/${encodeURIComponent(repo)}${url}`);
    if (!response.ok) throw new Error(`gitlab.com/api/v4/projects/${repo}${url} : HTTP ${response.status}`);
    return response.json();
  };
  try {
    const meta = await get('');
    const releases = await get('/releases?per_page=100');
    let readme = null;
    const raw = await fetch(`${meta.web_url}/-/raw/${meta.default_branch}/README.md`);
    if (raw.ok) readme = (await raw.text()).slice(0, README_MAX);
    return {
      host: 'gitlab',
      repo: meta.path_with_namespace,
      url: meta.web_url,
      createdAt: meta.created_at,
      pushedAt: meta.last_activity_at,
      description: meta.description,
      archived: meta.archived,
      fork: Boolean(meta.forked_from_project),
      parent: meta.forked_from_project?.path_with_namespace,
      releases: releases.map(r => ({
        tag: r.tag_name,
        name: r.name,
        publishedAt: r.released_at,
        prerelease: r.upcoming_release,
        notes: r.description ? r.description.slice(0, RELEASE_NOTES_MAX) : null
      })),
      readme
    };
  } catch (error) {
    return { host: 'gitlab', repo, error: error.message };
  }
}

async function writeDossiers(out) {
  const { historyIds, skippedIds } = readLocal();
  const list = pending(await fetchGames(), historyIds, skippedIds).slice(0, DOSSIER_GAMES).map(describe);
  const api = { remaining: Infinity };
  const games = {};
  for (const game of list) {
    games[game.id] = [];
    for (const { host, repo } of gameRepos(game.links)) {
      games[game.id].push(host === 'gitlab' ? await gitlabDossier(repo) : await githubDossier(repo, api));
    }
  }
  const dossiers = { generatedAt: new Date().toISOString(), games };
  const target = path.resolve(out);
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(dossiers));
  fs.renameSync(`${target}.tmp`, target);
  const errors = Object.values(games).flat().filter(d => d.error);
  console.log(`Dossiers GitHub/GitLab : ${Object.keys(games).length} fiches, ${Object.values(games).flat().length} dépôts, ${errors.length} en erreur`);
  for (const e of errors) console.log(`  ⚠️ ${e.repo} : ${e.error}`);
}

// The server's dossiers, by game id ({} if none can be read)
async function fetchDossiers() {
  try {
    const response = await fetch(DOSSIERS_URL);
    if (!response.ok) return {};
    return (await response.json()).games || {};
  } catch {
    return {};
  }
}

async function main() {
  const args = process.argv.slice(2);
  const arg = name => {
    const i = args.indexOf(name);
    return i !== -1 ? args[i + 1] : null;
  };

  if (args.includes('--dossiers')) {
    await writeDossiers(arg('--out') || path.join(ROOT, 'public', 'data', 'history-dossiers.json'));
    return;
  }

  const { historyIds, skippedIds } = readLocal();
  const list = pending(await fetchGames(), historyIds, skippedIds);
  if (args.includes('--count')) {
    console.log(list.length);
    return;
  }
  const limit = Number(arg('--limit') || 15);
  const dossiers = await fetchDossiers();
  const games = list.slice(0, limit).map(game => {
    const described = describe(game);
    const repos = gameRepos(described.links);
    // No dossier for a repository: the server has not gathered it yet (not a lack of sources)
    if (repos.length) described.repos = dossiers[game.id] || repos.map(r => ({ ...r, error: 'pas encore de dossier du serveur' }));
    return described;
  });
  console.log(JSON.stringify({ waiting: list.length, games }, null, 2));
}

if (require.main === module) {
  main().catch(error => {
    console.error(`❌ ${error.message}`);
    process.exit(1);
  });
}

module.exports = { pending, describe, githubRepos, gitlabRepos };
