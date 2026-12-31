#!/usr/bin/env node
/**
 * Releases of the projects the game pages link to (GitHub, GitLab, GameBanana,
 * Nexus Mods), see services/project-releases.js:
 * - kept in the `projectreleases` collection, where history-candidates.js looks for
 *   what a history lacks;
 * - the latest one of each project in Game.latestReleases, shown at the end of the
 *   game's History tab.
 *
 * Runs daily (cron task project-releases). Every GitHub feed is read, then the API is
 * asked only for the repositories that moved: 60 requests an hour are enough. The ones
 * left over when the quota is spent are read at the next run.
 *
 * Usage:
 *   node scripts/sync-project-releases.js [--dry-run] [--game <id>]
 */

const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const connectDB = require('../config/database');
const { Game, ProjectReleases } = require('../models');
const { gameProjects, latestReleases, readGithubFeed, READERS } = require('../services/project-releases');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const onlyGame = args.includes('--game') ? args[args.indexOf('--game') + 1] : null;
const CONCURRENCY = 3;
const PAUSE = 300;
// Several refusals in a row: GitHub is limiting us, the rest waits for the next run
const MAX_REFUSALS = 5;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Runs `task` on each item, CONCURRENCY at a time */
async function forEach(items, task) {
  const queue = [...items];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      await task(queue.shift());
      await pause(PAUSE);
    }
  }));
}

/** Every project the games link to, with the games that do */
function projectsOf(games) {
  const projects = new Map();
  for (const game of games) {
    for (const project of gameProjects(game)) {
      if (!projects.has(project.key)) projects.set(project.key, { ...project, games: [] });
      projects.get(project.key).games.push(game.id);
    }
  }
  return projects;
}

async function readProjects(projects, known) {
  const api = { remaining: Infinity };
  const stats = { read: 0, unchanged: 0, waiting: 0, errors: [] };
  let refusals = 0;

  await forEach(projects, async project => {
    const before = known.get(project.key);
    const now = new Date();
    const set = { host: project.host, games: project.games, checkedAt: now };
    try {
      if (project.host === 'github') {
        if (refusals >= MAX_REFUSALS) { stats.waiting++; return; }
        set.signature = await readGithubFeed(project);
        refusals = 0;
        if (before?.readAt && before.signature === set.signature) {
          stats.unchanged++;
          await save(project.key, set);
          return;
        }
      }
      Object.assign(set, await READERS[project.host](project, api), { readAt: now });
      stats.read++;
      await save(project.key, set, { error: '' });
    } catch (error) {
      if (error.code === 'QUOTA') { stats.waiting++; return; }
      if (error.status === 429) refusals++;
      stats.errors.push(`${project.key} : ${error.message}`);
      // What was known stays: the signature is kept too, so the next run asks again
      await save(project.key, { host: project.host, name: before?.name || project.name, games: project.games, checkedAt: now, error: error.message });
    }
  });
  return stats;
}

async function save(key, set, unset) {
  if (dryRun) return;
  await ProjectReleases.updateOne({ key }, { $set: set, ...(unset ? { $unset: unset } : {}) }, { upsert: true });
}

async function updateGames(games) {
  // A deleted repository has no page left to link to
  const projects = new Map((await ProjectReleases.find({ error: { $not: /HTTP 404/ } }).lean()).map(project => [project.key, project]));
  const signature = list => JSON.stringify((list || []).map(r => [r.project, r.version, new Date(r.publishedAt).getTime(), r.url]));
  const updates = [];
  for (const game of games) {
    const latest = latestReleases(game, gameProjects(game).map(({ key }) => projects.get(key)).filter(Boolean));
    if (signature(latest) !== signature(game.latestReleases)) {
      // The game itself has not changed: its updatedAt stays
      updates.push({ updateOne: { filter: { _id: game._id }, update: { $set: { latestReleases: latest } }, timestamps: false } });
    }
  }
  if (updates.length && !dryRun) await Game.bulkWrite(updates);
  return updates.length;
}

async function main() {
  await connectDB();
  const games = await Game.find(onlyGame ? { id: onlyGame } : { enabled: { $ne: false } })
    .select('id name official.name randomizer resources latestReleases').lean();
  // A project's games are counted on the whole site, even for a single game
  const all = onlyGame ? await Game.find({ enabled: { $ne: false } }).select('id resources').lean() : games;
  const everyProject = projectsOf(all);
  const wanted = onlyGame ? [...projectsOf(games).keys()].map(key => everyProject.get(key) || projectsOf(games).get(key)) : [...everyProject.values()];
  const known = new Map((await ProjectReleases.find().select('key name signature readAt').lean()).map(project => [project.key, project]));

  const { read, unchanged, waiting, errors } = await readProjects(wanted, known);
  const updated = await updateGames(games);
  let removed = 0;
  if (!onlyGame && !dryRun) ({ deletedCount: removed } = await ProjectReleases.deleteMany({ key: { $nin: [...everyProject.keys()] } }));

  console.log(`📦 ${wanted.length} projets : ${read} relus, ${unchanged} inchangés, ${waiting} remis au prochain passage (quota), ${errors.length} en erreur${removed ? `, ${removed} retirés` : ''}`);
  for (const error of errors) console.log(`  ⚠️ ${error}`);
  console.log(`🎮 ${updated} jeux dont la dernière version a changé${dryRun ? ' (--dry-run : rien écrit)' : ''}`);
  await mongoose.disconnect();
  // A few dead links are normal; most projects unreadable is a failure
  return errors.length > wanted.length / 4 ? 1 : 0;
}

main().then(code => process.exit(code), error => {
  console.error(`❌ ${error.message}`);
  process.exit(1);
});
