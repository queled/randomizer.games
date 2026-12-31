#!/usr/bin/env node
/**
 * Work of the weekly scheduled task that writes the histories (docs/HISTORIES.md):
 * - games of the site that have no history yet (public/data/history/<id>.json) and
 *   are not in data/history-skipped.json, oldest first, with what is known of them:
 *   names, links, origin;
 * - histories to update (--updates): something happened since their last review,
 *   kept in data/history-reviews.json (helpers/history-signals.js).
 *
 * The task's cloud session has no database and cannot reach api.github.com, so the
 * server gathers all it needs once a day (--dossiers, cron task history-dossiers)
 * into a static file of the site: what GitHub and GitLab say of the next games'
 * repositories, and the histories to update with the reasons why.
 *
 * Usage:
 *   node scripts/history-candidates.js                 # games without history, JSON, 15 at most
 *   node scripts/history-candidates.js --updates       # histories to update, strongest reason first
 *   node scripts/history-candidates.js --limit 5
 *   node scripts/history-candidates.js --count         # how many are waiting: new, updates
 *   node scripts/history-candidates.js --reviewed a b  # these histories are up to date as of the dossiers
 *   node scripts/history-candidates.js --dossiers --out public/data/history-dossiers.json  # on the server
 *     --max-updates 400                               # more histories to update than the usual 40, to catch up
 */

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { historySignals, uncitedLinks, compareCandidates } = require('../helpers/history-signals');
const { gameProjects } = require('../services/project-releases');

const SITE = process.env.SITE_URL_FOR_HISTORY || 'https://randomizer.games';
const API = `${SITE}/api/games`;
const DOSSIERS_URL = `${SITE}/data/history-dossiers.json`;
const ROOT = path.join(__dirname, '..');
const HISTORY_DIR = path.join(ROOT, 'public', 'data', 'history');
const SKIPPED = path.join(ROOT, 'data', 'history-skipped.json');
const REVIEWS = path.join(ROOT, 'data', 'history-reviews.json');
// Games given a dossier: a little more than one weekly batch
const DOSSIER_GAMES = 12;
const DOSSIER_UPDATES = 40;
const README_MAX = 12000;
const RELEASE_NOTES_MAX = 600;
// Histories to update: the notes of the new releases matter more than the README
const UPDATE_README_MAX = 5000;
const UPDATE_NOTES_MAX = 2000;
const UPDATE_RELEASES = 20;
// Releases read per project (services/project-releases.js): with that many, the oldest may be missing
const RELEASES_READ = 100;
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

// ==================== Histories to update ====================

const readHistoryFile = id => JSON.parse(fs.readFileSync(path.join(HISTORY_DIR, `${id.toLowerCase()}.json`), 'utf8'));

function readReviews() {
  try { return JSON.parse(fs.readFileSync(REVIEWS, 'utf8')).games || {}; } catch { return {}; }
}

/** One line per game, in order: two edits of the file seldom touch the same place */
function writeReviews(games) {
  const lines = Object.keys(games).sort().map(id => `    ${JSON.stringify(id)}: ${JSON.stringify(games[id])}`);
  fs.writeFileSync(REVIEWS, `{\n  "games": {\n${lines.join(',\n')}\n  }\n}\n`);
}

/**
 * Every history with a reason to be updated, first the ones that need it most:
 * [{ game, reviewed, signals, projects }]. `projects` maps a project's key to its releases.
 */
function toUpdate(games, { historyIds, reviews, projects, tournaments = new Map(), now = new Date() }) {
  const out = [];
  for (const game of games) {
    const id = game.id.toLowerCase();
    if (game.enabled === false || !historyIds.has(id)) continue;
    // Written from the admin, never reviewed since: up to date when it was saved
    const review = reviews[id] || { reviewed: fs.statSync(path.join(HISTORY_DIR, `${id}.json`)).mtime.toISOString() };
    const own = gameProjects(game).map(({ key }) => projects.get(key)).filter(Boolean);
    const signals = historySignals({ game, history: readHistoryFile(id), review, projects: own, firstTournament: tournaments.get(game.id), now });
    if (signals.length) out.push({ game, reviewed: review.reviewed, signals, projects: own });
  }
  return out.sort(compareCandidates);
}

const trimRelease = (release, notesMax) => ({
  tag: release.tag,
  title: release.title && release.title !== release.tag ? release.title : undefined,
  publishedAt: release.publishedAt,
  prerelease: release.prerelease || undefined,
  notes: release.notes && notesMax ? release.notes.slice(0, notesMax) : undefined
});

// "2030-01-15 | moon-v1.0 | Moon 1.0"
const shortRelease = ({ tag, title, publishedAt }) =>
  [new Date(publishedAt).toISOString().slice(0, 10), tag, title !== tag && title].filter(Boolean).join(' | ');

/** A history to update as the scheduled task reads it: why, and what each project says of itself */
async function updateDossier({ game, reviewed, signals, projects }) {
  const described = describe(game);
  const dossiers = [];
  for (const project of projects) {
    const since = new Date(reviewed);
    let readme;
    if (project.host === 'github') {
      const raw = await fetch(`https://raw.githubusercontent.com/${project.name}/HEAD/README.md`).catch(() => null);
      if (raw?.ok) readme = (await raw.text()).slice(0, UPDATE_README_MAX);
    }
    dossiers.push({
      host: project.host,
      project: project.name,
      url: `https://${project.key}`,
      createdAt: project.createdAt,
      description: project.description,
      error: project.error,
      releaseCount: project.releases?.length || 0,
      releases: (project.releases || []).slice(0, UPDATE_RELEASES).map(r => trimRelease(r, new Date(r.publishedAt) > since ? UPDATE_NOTES_MAX : 0)),
      // A repository shared by several games: the first release of one of them may be far down
      olderReleases: project.releases?.length > UPDATE_RELEASES ? project.releases.slice(UPDATE_RELEASES).map(shortRelease) : undefined,
      incomplete: project.releases?.length >= RELEASES_READ || undefined,
      readme
    });
  }
  return {
    id: game.id,
    name: described.name,
    officialName: described.officialName,
    page: described.page,
    reviewed,
    signals: signals.map(({ project, releases, ...signal }) => ({
      ...signal,
      ...(project ? { project: project.name, releases: releases.map(r => `${r.tag} (${new Date(r.publishedAt).toISOString().slice(0, 10)})`) } : {})
    })),
    links: described.links,
    projects: dossiers
  };
}

/** Reads the database (on the server): the updates of the dossiers file */
async function gatherUpdates(historyIds, max) {
  const mongoose = require('mongoose');
  const connectDB = require('../config/database');
  const { Game, Tournament, ProjectReleases } = require('../models');
  await connectDB();
  try {
    const games = await Game.find({ enabled: { $ne: false } }).lean();
    const projects = new Map((await ProjectReleases.find().lean()).map(project => [project.key, project]));
    const ids = new Map(games.map(game => [String(game._id), game.id]));
    const first = await Tournament.aggregate([
      { $match: { startDate: { $ne: null } } },
      { $sort: { startDate: 1 } },
      { $group: { _id: '$game', id: { $first: '$_id' }, name: { $first: '$name' }, startDate: { $first: '$startDate' } } }
    ]);
    const tournaments = new Map(first.map(t => [ids.get(String(t._id)), { name: t.name, startDate: t.startDate, url: `${SITE}/tournaments/${t.id}` }]));
    const list = toUpdate(games, { historyIds, reviews: readReviews(), projects, tournaments });
    const updates = [];
    for (const candidate of list.slice(0, max)) updates.push(await updateDossier(candidate));
    return { waiting: list.length, updates };
  } finally {
    await mongoose.disconnect();
  }
}

/** Marks histories as reviewed: what happened up to the dossiers, and the links left out on purpose */
async function markReviewed(ids) {
  const { historyIds } = readLocal();
  const reviews = readReviews();
  const { generatedAt, updates = [] } = await fetchDossiers();
  for (const id of ids.map(value => value.toLowerCase())) {
    if (!historyIds.has(id)) throw new Error(`${id} : pas de fichier d’histoire`);
    const response = await fetch(`${API}/${encodeURIComponent(id)}`);
    if (!response.ok) throw new Error(`${API}/${id} : HTTP ${response.status}`);
    const links = uncitedLinks(await response.json(), readHistoryFile(id)).map(link => link.key);
    const reviewed = generatedAt && updates.some(update => update.id.toLowerCase() === id) ? generatedAt : new Date().toISOString();
    reviews[id] = { reviewed, ...(links.length ? { links } : {}) };
  }
  // Merged, renamed or deleted games leave the file
  for (const id of Object.keys(reviews)) if (!historyIds.has(id)) delete reviews[id];
  writeReviews(reviews);
  console.log(`✅ ${ids.length} histoires marquées comme relues`);
}

async function writeDossiers(out, maxUpdates) {
  const startedAt = new Date().toISOString();
  const { historyIds, skippedIds } = readLocal();
  const { waiting, updates } = await gatherUpdates(historyIds, maxUpdates);
  const list = pending(await fetchGames(), historyIds, skippedIds).slice(0, DOSSIER_GAMES).map(describe);
  const api = { remaining: Infinity };
  const games = {};
  for (const game of list) {
    games[game.id] = [];
    for (const { host, repo } of gameRepos(game.links)) {
      games[game.id].push(host === 'gitlab' ? await gitlabDossier(repo) : await githubDossier(repo, api));
    }
  }
  const dossiers = { generatedAt: startedAt, games, updatesWaiting: waiting, updates };
  const target = path.resolve(out);
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(dossiers));
  fs.renameSync(`${target}.tmp`, target);
  const errors = Object.values(games).flat().filter(d => d.error);
  console.log(`Dossiers GitHub/GitLab : ${Object.keys(games).length} fiches, ${Object.values(games).flat().length} dépôts, ${errors.length} en erreur`);
  for (const e of errors) console.log(`  ⚠️ ${e.repo} : ${e.error}`);
  const reasons = {};
  for (const update of updates) reasons[update.signals[0].type] = (reasons[update.signals[0].type] || 0) + 1;
  console.log(`Histoires à mettre à jour : ${waiting}, dont ${updates.length} dans les dossiers (${Object.entries(reasons).map(([type, n]) => `${type} ${n}`).join(', ') || 'aucune'})`);
}

// The server's dossiers: { generatedAt, games, updatesWaiting, updates } ({} if they cannot be read)
async function fetchDossiers() {
  try {
    const response = await fetch(DOSSIERS_URL);
    return response.ok ? await response.json() : {};
  } catch {
    return {};
  }
}

/** Updates of the dossiers still to do: the ones reviewed since the dossiers were written are out */
function remainingUpdates({ generatedAt, updates = [] }, reviews) {
  return updates.filter(update => {
    const review = reviews[update.id.toLowerCase()];
    return !review || new Date(review.reviewed) < new Date(generatedAt);
  });
}

async function main() {
  const args = process.argv.slice(2);
  const arg = name => {
    const i = args.indexOf(name);
    return i !== -1 ? args[i + 1] : null;
  };

  if (args.includes('--dossiers')) {
    await writeDossiers(arg('--out') || path.join(ROOT, 'public', 'data', 'history-dossiers.json'), Number(arg('--max-updates') || DOSSIER_UPDATES));
    return;
  }

  if (args.includes('--reviewed')) {
    const ids = args.slice(args.indexOf('--reviewed') + 1).filter(value => !value.startsWith('--'));
    if (!ids.length) throw new Error('--reviewed <id>…');
    await markReviewed(ids);
    return;
  }

  const limit = Number(arg('--limit') || 15);
  if (args.includes('--updates')) {
    const all = await fetchDossiers();
    if (!all.generatedAt) throw new Error(`${DOSSIERS_URL} illisible`);
    if (!all.updates) throw new Error(`${DOSSIERS_URL} ne liste pas encore les histoires à mettre à jour (serveur pas à jour)`);
    const left = remainingUpdates(all, readReviews());
    const waiting = all.updatesWaiting - (all.updates.length - left.length);
    console.log(JSON.stringify({ generatedAt: all.generatedAt, waiting, games: left.slice(0, limit) }, null, 2));
    return;
  }

  const { historyIds, skippedIds } = readLocal();
  const list = pending(await fetchGames(), historyIds, skippedIds);
  const all = await fetchDossiers();
  if (args.includes('--count')) {
    const done = (all.updates || []).length - remainingUpdates(all, readReviews()).length;
    console.log(`${list.length} fiches sans histoire, ${(all.updatesWaiting || 0) - done} histoires à mettre à jour`);
    return;
  }
  const dossiers = all.games || {};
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

module.exports = { pending, describe, githubRepos, gitlabRepos, toUpdate, remainingUpdates, updateDossier };
