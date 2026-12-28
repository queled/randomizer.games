#!/usr/bin/env node
/**
 * Sync the randomizer runs of European Speedrunner Assembly (ESA) marathons
 *
 * ESA publishes the schedule of each marathon on Horaro (services/horaro.js),
 * two streams a marathon, plus side events (Movember, DreamHack, Jingle Jam…).
 * A row is a run: game, runners, category. A run counts when its game or
 * category speaks of a randomizer, like the GDQ runs (scripts/sync-gdq-runs.js);
 * it goes to the `marathonruns` collection with the game of the site it is a
 * randomizer of (helpers/marathon-games.js). Runs of a game the site does not
 * have are left out (listed in the output).
 *
 * VOD: ESA uploads its runs to its YouTube channel, weeks or months later, titled
 * "Game [Category] by Runner - #ESASummer26". A run gets the upload tagged with its
 * marathon that names its game (and its category when several do). Without one,
 * the link of the schedule when it is a VOD of ESA's (some are unlisted): the Twitch
 * VODs of past marathons are gone, and the links of old schedules may be a runner's
 * own video. 2 units for 50 uploads.
 *
 * A run is known by its schedule, game and category, which do not move when the
 * schedule is reordered. A schedule read again drops the runs it no longer has.
 *
 * Usage:
 *   node scripts/sync-esa-runs.js                 # schedules of the last 400 days
 *   node scripts/sync-esa-runs.js --all           # every schedule (one-off backfill)
 *   node scripts/sync-esa-runs.js --dry-run
 */

const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const connectDB = require('../config/database');
const { Game, MarathonRun } = require('../models');
const horaro = require('../services/horaro');
const youtube = require('../services/youtube');
const twitchVods = require('../services/twitch-vods');
const { GAME_FIELDS, gameMatcher, cleanName, norm } = require('../helpers/marathon-games');

const SOURCE = 'esa';
// The ESA event on Horaro (https://horaro.net/esa)
const ESA_EVENT = { id: '7a50r46ezxb6yxb41b', slug: 'esa' };
const YOUTUBE_HANDLE = 'esamarathon';
// ESA's Twitch channels, whose VODs the schedules link
const TWITCH_LOGINS = ['esamarathon', 'esamarathon2'];
// VODs are added months after a marathon: recent schedules are read again
const RECENT_DAYS = 400;
const RANDOMIZER_RE = /\brando\b|randomi[sz]er|archipelago|multiworld/i;
// Run name → game id, for names the game names do not find
const GAME_HINTS = [
  [/^pok[eé]mon crystal( randomizer)?$/i, 'pkmnc'],
  [/^pok[eé]mon fire ?red$/i, 'pkmnfl'],
  // The randomizer runs on the Definitive Edition
  [/^ori and the blind forest$/i, 'oatbfdd'],
  // The randomizer is for the Final Mix, on PC
  [/^kingdom hearts (2|ii)$/i, 'kh2fm'],
  [/^super mario 64 archipelago$/i, 'sm64'],
  // In 4:3 on PC: the original game, which the randomizer is for, not the remake
  [/^resident evil 3$/i, 're3m'],
  [/^teenage mutant ninja turtles$/i, 'tmnt'],
  [/^super mario land 2\b/i, 'sml26gc']
];
// Side events, by schedule slug: their name (the schedule's is terse) and the tag of their uploads
const SIDE_EVENTS = {
  '2018-movember': { name: 'ESA Movember 2018', tag: /#ESAMovember\b/i },
  tceu19: { name: 'ESA TwitchCon Europe 2019', tag: /#TCEU19\b/i },
  dhw19: { name: 'ESA DreamHack Winter 2019', tag: /#DHW19\b/i },
  together2020: { name: 'ESA Together 2020', tag: /#ESATogether2020\b/i },
  coronarelief: { name: 'ESA Corona Relief 2020', tag: /#ESACoronaRelief\b/i },
  summeronline: { name: 'ESA Summer Online 2020', tag: /#ESASummerOnline\b/i },
  '2023-legends': { name: 'ESA Legends: Final Fantasy 2023', tag: /#ESALegends/i },
  'jingle-jam25': { name: 'ESA Jingle Jam 2025', tag: /^ESA Jingle Jam\b/i },
  '2026-halloween': { name: 'ESA Halloween 2026', tag: /^ESA Halloween 2026\b/i }
};

function parseArgs() {
  const args = process.argv.slice(2);
  return { dryRun: args.includes('--dry-run'), all: args.includes('--all') };
}

/**
 * The marathon of a schedule: both streams of a marathon share it.
 * "2026-summer1" → ESA Summer 2026 (ESASummer26, as its uploads are tagged); "2019-one",
 * "2014-blue", "2016" → ESA Summer of their year, the only marathon of the year then.
 */
function eventOf(schedule) {
  const slug = schedule.slug;
  if (SIDE_EVENTS[slug]) return { short: `ESA-${slug}`, name: SIDE_EVENTS[slug].name };
  const m = slug.match(/^(\d{4})(?:-(summer|winter|one|two|blue|yellow|purple)\d?)?$/);
  if (!m) return { short: `ESA-${slug}`, name: `ESA ${schedule.name}` };
  const season = m[2] === 'winter' ? 'Winter' : 'Summer';
  return { short: `ESA${season}${m[1].slice(2)}`, name: `ESA ${season} ${m[1]}` };
}

/** What the uploads of a schedule's marathon are tagged with, null when unknown */
function eventTag(schedule) {
  if (SIDE_EVENTS[schedule.slug]) return SIDE_EVENTS[schedule.slug].tag;
  const { short } = eventOf(schedule);
  return short.startsWith('ESA-') ? null : new RegExp(`#${short}\\b`, 'i');
}

/** Randomizer runs of a schedule, as `marathonruns` documents without their game; `link` is the schedule's */
function scheduleRuns(schedule) {
  const columns = schedule.columns || [];
  const gameCol = horaro.columnIndex(columns, /^game$/i);
  const runnersCol = horaro.columnIndex(columns, /^(player|runner)/i);
  const categoryCol = horaro.columnIndex(columns, /^category$/i);
  if (gameCol < 0) return [];
  const event = eventOf(schedule);
  const seen = new Map();
  const runs = [];
  for (const item of schedule.items || []) {
    const data = item.data || [];
    const game = horaro.parseCell(data[gameCol]);
    const category = categoryCol >= 0 ? horaro.parseCell(data[categoryCol]).text : '';
    if (!game.text || !RANDOMIZER_RE.test(`${game.text} ${category}`)) continue;
    // The same game and category twice in a schedule: the second one gets a number
    const key = `${schedule.slug}/${norm(game.text)}/${norm(category)}`;
    const count = (seen.get(key) || 0) + 1;
    seen.set(key, count);
    runs.push({
      source: SOURCE,
      externalId: count > 1 ? `${key}#${count}` : key,
      event,
      name: game.text.replace(/\s+/g, ' '),
      category: category.replace(/\s+/g, ' '),
      runners: runnersCol >= 0 ? horaro.parseNames(data[runnersCol]) : [],
      startedAt: item.scheduled_t ? new Date(item.scheduled_t * 1000) : null,
      runTime: item.length_t || null,
      link: game.url
    });
  }
  return runs;
}

/**
 * "#ESAMovember Speedruns - Game [Category] by Runner - #Tag" → { game, category };
 * null for a title without "[Category]" (uploads of other events).
 */
function parseUploadTitle(title) {
  const m = String(title || '').match(/^(.*?)\s*\[(.+)\]/);
  if (!m) return null;
  const game = m[1].split(' - ').pop().trim();
  return game ? { game, category: m[2].trim() } : null;
}

/**
 * The upload of a run among its marathon's (`uploads`: { id, title }): the one naming its
 * game, or among several the one naming its category too. null when none, or when unsure.
 */
function findUpload(run, uploads) {
  // "Super Mario 64 Randomizer" in the schedule, "Super Mario 64 [… Randomizer]" uploaded
  const game = norm(cleanName(run.name));
  const named = uploads.filter(u => norm(cleanName(u.parsed.game)) === game);
  if (named.length <= 1) return named[0] || null;
  const sameCategory = named.filter(u => norm(u.parsed.category) === norm(run.category));
  return sameCategory.length === 1 ? sameCategory[0] : null;
}

/**
 * ESA's uploads since `since` ({ id, title, parsed }) and the ids of ESA's videos among
 * them and the schedules' links (unlisted ones are not among the uploads).
 * null when YouTube cannot be asked (no key, no quota left).
 */
async function esaYoutube(since, runs) {
  if (!youtube.hasKey()) {
    console.log('   ⚠️  YOUTUBE_API_KEY manquant : VOD YouTube non cherchées');
    return null;
  }
  try {
    return await readEsaYoutube(since, runs);
  } catch (error) {
    if (!youtube.isQuotaError(error)) throw error;
    console.log('   ⚠️  Quota YouTube épuisé : VOD laissées telles quelles');
    return null;
  }
}

async function readEsaYoutube(since, runs) {
  const channel = await youtube.getChannelByHandle(YOUTUBE_HANDLE);
  if (!channel) throw new Error(`chaîne YouTube @${YOUTUBE_HANDLE} introuvable`);
  const videos = await youtube.getUploads(channel, since);
  const ids = new Set(videos.map(v => v.id));
  const linked = runs.map(run => youtube.videoId(run.link)).filter(id => id && !ids.has(id));
  if (linked.length) {
    for (const v of (await youtube.getVideos(linked)).values()) {
      if (v.snippet.channelId === channel.id) ids.add(v.id);
    }
  }
  const uploads = videos.map(v => ({ id: v.id, title: v.snippet.title, parsed: parseUploadTitle(v.snippet.title) })).filter(u => u.parsed);
  return { uploads, ids };
}

/** Twitch VODs of ESA's among the schedules' links (id set); empty when Twitch cannot be asked */
async function esaTwitchVods(runs) {
  const ids = runs.map(run => twitchVods.videoId(run.link)).filter(Boolean);
  if (!ids.length) return new Set();
  try {
    const videos = await twitchVods.getVideos(ids);
    return new Set([...videos.values()].filter(v => TWITCH_LOGINS.includes(String(v.user_login).toLowerCase())).map(v => v.id));
  } catch (error) {
    console.log(`   ⚠️  VOD Twitch non vérifiées : ${error.message}`);
    return new Set();
  }
}

/** The VOD of a run: its upload, else the schedule's link when it is one of ESA's VODs */
function runVideos(run, upload, uploadIds, twitchIds) {
  if (upload) return [{ type: 'youtube', url: `https://www.youtube.com/watch?v=${upload.id}` }];
  const link = run.link;
  if (twitchVods.videoId(link) && twitchIds.has(twitchVods.videoId(link))) return [{ type: 'twitch', url: link }];
  if (youtube.videoId(link) && uploadIds.has(youtube.videoId(link))) return [{ type: 'youtube', url: link }];
  return [];
}

async function main() {
  const opts = parseArgs();
  if (opts.dryRun) console.log('📋 Mode DRY-RUN : rien n’est écrit en base');
  await connectDB();
  const stats = { schedules: 0, runs: 0, saved: 0, videos: 0, removed: 0, unknownGame: 0, errors: 0 };

  try {
    const games = await Game.find({}).select(GAME_FIELDS).lean();
    const findGame = gameMatcher(games, GAME_HINTS);
    const since = Date.now() - RECENT_DAYS * 24 * 3600 * 1000;
    const schedules = (await horaro.listSchedules(ESA_EVENT)).filter(s => opts.all || new Date(s.start).getTime() >= since);
    console.log(`\n🎮 ${schedules.length} planning(s) ESA à lire`);
    if (!schedules.length) return;

    const read = [];
    for (const summary of schedules) {
      try {
        const schedule = await horaro.getSchedule(ESA_EVENT, summary);
        read.push({ schedule, runs: scheduleRuns(schedule) });
      } catch (error) {
        console.log(`   ❌ ${summary.slug} : ${error.message}`);
        stats.errors++;
      }
    }
    const allRuns = read.flatMap(r => r.runs);
    // Uploads come after the marathon: from the first schedule read
    const first = new Date(Math.min(...schedules.map(s => new Date(s.start).getTime())));
    // Without YouTube, the runs' VODs are left as they are
    const esa = allRuns.length ? await esaYoutube(first, allRuns) : null;
    const { uploads, ids: uploadIds } = esa || { uploads: [], ids: new Set() };
    const twitchIds = await esaTwitchVods(allRuns);
    if (esa) console.log(`   ${uploads.length} vidéo(s) YouTube d’ESA lue(s)`);

    for (const { schedule, runs } of read) {
      stats.schedules++;
      stats.runs += runs.length;
      const tag = eventTag(schedule);
      const eventUploads = tag ? uploads.filter(u => tag.test(u.title)) : [];

      const keep = [];
      for (const { link, ...run } of runs) {
        const game = findGame({ name: run.name });
        if (!game) {
          stats.unknownGame++;
          console.log(`   ⚠️  ${run.event.name} : « ${run.name} — ${run.category} » sans jeu sur le site`);
          continue;
        }
        const videos = runVideos({ ...run, link }, findUpload(run, eventUploads), uploadIds, twitchIds);
        const doc = { ...run, game: game._id, gameSlug: game.id };
        if (esa) doc.videos = videos;
        keep.push(doc.externalId);
        stats.saved++;
        stats.videos += videos.length;
        console.log(`   📺 ${doc.event.name} : ${doc.name} — ${doc.category} → ${game.id}${!esa ? '' : videos.length ? ` (${videos[0].url})` : ' (sans VOD)'}`);
        if (!opts.dryRun) {
          const update = esa ? { $set: doc } : { $set: doc, $setOnInsert: { videos: [] } };
          await MarathonRun.updateOne({ source: SOURCE, externalId: doc.externalId }, update, { upsert: true });
        }
      }

      // Runs the schedule no longer has (renamed, cancelled)
      const prefix = new RegExp(`^${schedule.slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`);
      const stale = { source: SOURCE, externalId: { $regex: prefix, $nin: keep } };
      const removed = opts.dryRun ? await MarathonRun.countDocuments(stale) : (await MarathonRun.deleteMany(stale)).deletedCount;
      if (removed) console.log(`   🗑️  ${schedule.slug} : ${removed} run(s) retirée(s) du planning`);
      stats.removed += removed;
    }
  } catch (error) {
    console.log(`   ❌ ${error.message}`);
    stats.errors++;
  } finally {
    console.log('\n📊 Résumé ESA');
    console.log(`Plannings lus : ${stats.schedules}`);
    console.log(`Runs randomizer : ${stats.runs}`);
    console.log(`Runs enregistrés : ${stats.saved}`);
    console.log(`VOD : ${stats.videos}`);
    console.log(`Runs retirées : ${stats.removed}`);
    console.log(`Sans jeu sur le site : ${stats.unknownGame}`);
    console.log(`Erreurs : ${stats.errors}`);
    await mongoose.disconnect();
  }
  if (stats.errors) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { eventOf, eventTag, scheduleRuns, parseUploadTitle, findUpload };
