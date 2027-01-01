#!/usr/bin/env node
/**
 * Sync the qualifiers of the Mido's House tournaments whose bracket is not drawn yet
 *
 * A tournament known from its start.gg bracket only would show up after weeks of qualifiers.
 * For each event of helpers/midos-qualifiers.js:
 *   - the tournament is created from the event (`source.type: 'midos-house'`), which is enough for
 *     sync-schedule-sites.js to give it the times and restreams of its races;
 *   - the racetime.gg rooms Mido's House opened for its qualifiers are attached to it;
 *   - the official standings are copied from the event's Entrants page, points included, until the
 *     bracket starts: the page then only lists the players signed up for it.
 * Once the event page links its start.gg bracket, discover-tournaments.js imports it: the main
 * one is saved on this same tournament (`bracketFilter`), any other on a tournament of its own.
 *
 * Usage:
 *   node scripts/sync-midos-qualifiers.js
 *   node scripts/sync-midos-qualifiers.js --event s/10
 *   node scripts/sync-midos-qualifiers.js --dry-run
 */

const path = require('path');
const { execFileSync } = require('child_process');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const connectDB = require('../config/database');
const { Game, Tournament, Race, Player } = require('../models');
const scheduleSites = require('../services/schedule-sites');
const { QUALIFIER_PHASE, importRacetimeRace } = require('../services/tournament-qualifiers');
const { releaseCancelledRooms, roomPath } = require('../helpers/schedule-rooms');
const { EVENTS, parseStandings, parseRacetimeAccount, keepStandings } = require('../helpers/midos-qualifiers');

const DAY_MS = 24 * 3600 * 1000;
// Everything is settled this long after the bracket started
const OVER_AFTER_MS = 14 * DAY_MS;
// A room the base still misses this long after the start was not seen by sync-racetime-global.js
const IMPORT_AFTER_MS = 3 * 3600 * 1000;
const PROFILES_PER_RUN = 40;
const PROFILE_DELAY_MS = 300;
const DISCOVERY_TIMEOUT_MS = 3 * 60 * 1000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { dryRun: args.includes('--dry-run'), events: [] };
  args.forEach((arg, i) => { if (arg === '--event' && args[i + 1]) opts.events.push(args[i + 1]); });
  return opts;
}

async function getQualifiers(series, event) {
  const data = await scheduleSites.graphql(
    'query($series: String!, $event: String!) { series(name: $series) { event(name: $event) { races { start room phase } } } }',
    { series, event }
  );
  return (data?.series?.event?.races || [])
    .filter(race => race.phase === 'Qualifier' && race.start)
    .map(race => ({ startAt: new Date(race.start), room: roomPath(race.room).replace(/\/+$/, '') || null }))
    .sort((a, b) => a.startAt - b.startAt);
}

/**
 * racetime.gg accounts of the players the standings link to their Mido's House account: known
 * from the last run, else read on their public profile there, a few at a time.
 */
async function addAccounts(standings, stored) {
  const known = new Map((stored || []).filter(s => s.midosUserId && s.userId).map(s => [s.midosUserId, s.userId]));
  const missing = standings.filter(s => !s.userId && s.midosUserId && !known.has(s.midosUserId)).slice(0, PROFILES_PER_RUN);
  for (const { midosUserId, name } of missing) {
    try {
      const userId = parseRacetimeAccount(await scheduleSites.getUserPage(midosUserId));
      if (userId) known.set(midosUserId, userId);
    } catch (err) {
      console.log(`     ⚠️  Profil Mido's House de ${name} illisible (${err.message})`);
    }
    await sleep(PROFILE_DELAY_MS);
  }
  return standings.map(s => ({ ...s, userId: s.userId || known.get(s.midosUserId) || null }));
}

async function attachRooms(tournament, qualifiers, { dryRun }) {
  const rooms = qualifiers.map(q => q.room).filter(Boolean);
  const stored = new Set(await Race.distinct('url', { url: { $in: rooms } }));
  const late = qualifiers.filter(q => q.room && !stored.has(q.room) && Date.now() - q.startAt > IMPORT_AFTER_MS);
  // A race linked to another tournament, or to a match, stays there
  const free = {
    url: { $in: rooms },
    status: { $ne: 'cancelled' },
    matchId: null,
    startggSetId: null,
    $or: [{ tournamentId: null }, { tournamentId: tournament?._id, tournamentPhase: { $ne: QUALIFIER_PHASE } }]
  };
  if (dryRun) return { attached: await Race.countDocuments(free), imported: late.length };

  for (const { room } of late) await importRacetimeRace({ raceUrl: room, Race, Player });
  const { modifiedCount } = await Race.updateMany(free, { $set: { tournamentId: tournament._id, tournamentPhase: QUALIFIER_PHASE } });
  await releaseCancelledRooms(tournament._id, Race);
  return { attached: modifiedCount, imported: late.length };
}

// start.gg tournaments the event page links and the base does not have: imported at once, the
// daily discovery would bring them hours after the draw. One without players yet is left out by
// the discovery, and tried again on the next run.
async function importBrackets(series, event, { gameId, dryRun }) {
  const page = await scheduleSites.getEventPage(series, event);
  const slugs = [...new Set([...page.matchAll(/href="https?:\/\/(?:www\.)?start\.gg\/(tournament\/[a-z0-9-]+)/gi)].map(m => m[1].toLowerCase()))];
  let imported = 0;
  for (const slug of slugs) {
    if (await Tournament.exists({ startggSlug: new RegExp(`^${slug}(/|$)`, 'i') })) continue;
    console.log(`     🔗 Bracket start.gg lié par la page : ${slug}`);
    execFileSync(process.execPath, [
      path.join(__dirname, 'discover-tournaments.js'), '--source', 'startgg', '--game', gameId, '--startgg-slug', slug, ...(dryRun ? ['--dry-run'] : [])
    ], { stdio: 'inherit', timeout: DISCOVERY_TIMEOUT_MS });
    imported++;
  }
  return imported;
}

async function syncEvent(key, config, { dryRun }) {
  const [series, event] = key.split('/');
  const url = scheduleSites.eventUrl('midos', series, event);
  const bracketStart = new Date(config.bracketStart);
  const filter = { 'qualifiers.event': key };
  const stored = await Tournament.findOne(filter).select('startggId qualifiers').lean();
  if (stored?.startggId && Date.now() - bracketStart > OVER_AFTER_MS) {
    console.log(`  ⏭️  ${config.name} : qualifications terminées, bracket en place`);
    return;
  }

  const qualifiers = await getQualifiers(series, event);
  if (!qualifiers.length) {
    console.log(`  ⏭️  ${config.name} : aucune qualification sur Mido's House`);
    return;
  }
  const rooms = qualifiers.map(q => q.room).filter(Boolean);

  let standings = stored?.qualifiers?.standings || [];
  if (Date.now() < bracketStart) {
    const fresh = parseStandings(await scheduleSites.getEventPage(series, event, 'teams'));
    const kept = keepStandings(standings, fresh);
    if (kept === fresh) standings = await addAccounts(fresh, standings);
    else if (fresh.length) console.log(`     ⚠️  Classement réduit de ${standings.length} à ${fresh.length} joueurs : l'ancien est gardé`);
  }

  const fields = {
    'qualifiers.event': key,
    'qualifiers.startAt': qualifiers[0].startAt,
    'qualifiers.endAt': qualifiers[qualifiers.length - 1].startAt,
    'qualifiers.total': qualifiers.length,
    'qualifiers.minFinished': config.minFinished,
    'qualifiers.cuts': config.cuts,
    'qualifiers.url': `${url}/teams`,
    'qualifiers.standings': standings
  };
  // Until its bracket takes over
  if (!stored?.startggId) {
    const game = await Game.findOne({ id: config.gameId }).select('_id id name randomizer').lean();
    if (!game) throw new Error(`jeu ${config.gameId} introuvable`);
    Object.assign(fields, {
      name: config.name,
      game: game._id,
      gameSlug: game.id,
      gameId: game.id,
      gameName: game.randomizer?.displayName || game.name,
      url: key,
      fullUrl: url,
      tournamentType: 'double_elimination',
      state: 'underway',
      startDate: qualifiers[0].startAt,
      participantsCount: standings.length,
      'midosHouse.site': 'midos',
      'midosHouse.series': series,
      'midosHouse.event': event,
      'midosHouse.url': url,
      'source.type': 'midos-house',
      'source.externalId': key,
      'source.url': url,
      'source.importedAt': new Date()
    });
  }
  if (!dryRun) await Tournament.updateOne(filter, { $set: fields }, { upsert: true });

  const tournament = dryRun ? stored : await Tournament.findOne(filter).select('_id').lean();
  const { attached, imported } = await attachRooms(tournament, qualifiers, { dryRun });
  const unknown = standings.filter(s => !s.userId).length;
  console.log(`  ✅ ${config.name} : ${qualifiers.length} qualifications, ${rooms.length} room(s), ${attached} course(s) rattachée(s)${imported ? `, ${imported} importée(s)` : ''}, ${standings.length} joueur(s) classé(s)${unknown ? ` dont ${unknown} sans compte racetime connu` : ''}`);
  if (!stored?.startggId) await importBrackets(series, event, { gameId: config.gameId, dryRun });
}

async function main() {
  const opts = parseArgs();
  await connectDB();
  try {
    console.log(`\n🎯 Sync qualifications Mido's House${opts.dryRun ? ' (dry-run)' : ''}`);
    const keys = opts.events.length ? opts.events : Object.keys(EVENTS);
    for (const key of keys) {
      try {
        if (!EVENTS[key]) throw new Error('événement hors config');
        await syncEvent(key, EVENTS[key], opts);
      } catch (err) {
        console.error(`  ❌ ${key} : ${err.message}`);
        process.exitCode = 1;
      }
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(err => {
  console.error("❌ Erreur sync qualifications Mido's House:", err.message);
  process.exitCode = 1;
});
