#!/usr/bin/env node
/**
 * Sync race restreams from Twitch titles
 *
 * Mido's House lists the restreams it schedules; races set up by hand
 * (tie-breaks...) have none there. This looks for them on Twitch, on the
 * channels that restream the tournament (according to Mido's House), the
 * community channels restreaming events Mido's House does not list them for
 * and the channel of whoever opened the racetime.gg room, players' own
 * channels aside:
 * a broadcast whose title names the race's players (racetime.gg name or Twitch
 * channel, both of a 1v1, half of a bigger room) and no other event.
 *   - running race: that channel live now;
 *   - finished race: its past broadcast covering the race start, linked at
 *     that moment, looked up until 12 h after the race end;
 * Running races also look at every channel live in the game's Twitch category (and the
 * ones its players stream in), finished races without a VOD at the category's past
 * broadcasts of the week; a channel found once is looked up for the tournament's other races.
 *   - --highlights: highlights / uploads (kept by Twitch) for older races, when
 *     the title fits one race of the tournament only.
 * Then on YouTube (with YOUTUBE_API_KEY), where restreamers archive their broadcasts
 * once Twitch deletes them: the uploads of the channels kept by
 * scripts/discover-youtube-restreamers.js, matched the same way (the broadcast running
 * at the race start, or an upload whose title fits one race only, or one uploaded up to a
 * year later, by the names of its players or teams and its game number, matched with the
 * races of the last year whatever --days says). The tournament page
 * shows Twitch first.
 * Stored in `race.restreams`. VODs Twitch or YouTube has deleted since are dropped,
 * keeping who restreamed: Twitch ones checked at every run, YouTube ones once a day (quota).
 *
 * Usage:
 *   node scripts/sync-race-restreams.js                 # running races, finished in the last 2 days
 *   node scripts/sync-race-restreams.js --days 60       # backfill, as far as Twitch keeps past broadcasts
 *   node scripts/sync-race-restreams.js --days 60 --recheck   # again for races already searched (a channel added)
 *   node scripts/sync-race-restreams.js --days 3650 --highlights   # older races: highlights
 *   node scripts/sync-race-restreams.js --days 3650 --youtube-only # older races: YouTube alone
 *   node scripts/sync-race-restreams.js --days 3650 --youtube-only --tournament <id> [--tournament <id>]
 *                                                       # only the races of these tournaments (just imported)
 *   node scripts/sync-race-restreams.js --dry-run
 */

const path = require('path');
const axios = require('axios');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const connectDB = require('../config/database');
const { Game, Match, Race, Tournament, YoutubeChannel } = require('../models');
const twitchVods = require('../services/twitch-vods');
const youtube = require('../services/youtube');
const { titleFitsEvent, titleNamesRace, LANGUAGE_NAMES } = require('../helpers/restream-titles');
const { raceIndex, matchVideo, matchScheduleUploads } = require('../helpers/youtube-restreams');

const RACETIME_DELAY_MS = 500;
const RETRY_AFTER_END_MS = 12 * 3600 * 1000;
const LIVE_STATUSES = ['open', 'invitational', 'in_progress'];
// A highlight is cut from the broadcast within days of the race
const HIGHLIGHT_MAX_DELAY_MS = 14 * 24 * 3600 * 1000;
const SAME_RACE_MS = 3600 * 1000;
// Twitch lists a category's past broadcasts of the last week
const CATEGORY_ARCHIVES_MS = 6 * 24 * 3600 * 1000;
// Community channels restreaming in their language, looked up for every
// tournament; the language comes from the broadcast
const COMMUNITY_RESTREAMERS = ['randomizerbrasil'];
// YouTube keeps broadcasts: races this old at least are looked up there
const YOUTUBE_MIN_DAYS = 30;
// A schedule's uploads come up to a year after the race (SpeedGaming): the races of the last
// year are matched with the uploads read
const LATE_UPLOAD_DAYS = 365;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { dryRun: false, days: 2, highlights: false, recheck: false, youtubeOnly: false, tournaments: [] };
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--dry-run': opts.dryRun = true; break;
      case '--highlights': opts.highlights = true; break;
      case '--recheck': opts.recheck = true; break;
      case '--youtube-only': opts.youtubeOnly = true; break;
      case '--tournament': opts.tournaments.push(args[++i]); break;
      case '--days': opts.days = Math.max(1, parseInt(args[++i], 10) || 2); break;
    }
  }
  return opts;
}

// Races of the tournaments given with --tournament, or of every tournament
function tournamentFilter({ tournaments }) {
  return tournaments && tournaments.length ? { $in: tournaments.map(id => new mongoose.Types.ObjectId(id)) } : { $ne: null };
}

function roomPath(url) {
  return String(url || '').replace(/^https?:\/\/(?:www\.)?racetime\.gg/i, '').replace(/\/+$/, '').toLowerCase();
}

function channelUrl(login) {
  return `https://twitch.tv/${login}`;
}

const validLogin = login => /^[A-Za-z0-9_]{1,25}$/.test(login || '');

// Players (racetime.gg name and Twitch channel) and who opened the room, from the racetime.gg race data
async function getRoom(raceUrl) {
  const { data } = await axios.get(`https://racetime.gg${raceUrl}/data`, {
    timeout: 20000,
    headers: { 'User-Agent': 'RandomizerWebsite/1.0' }
  });
  const players = (data.entrants || []).map(e => ({
    names: [e.user && e.user.name, e.user && e.user.twitch_name].filter(Boolean),
    twitchName: e.user && validLogin(e.user.twitch_name) ? e.user.twitch_name.toLowerCase() : null
  }));
  const opener = data.opened_by && validLogin(data.opened_by.twitch_name) ? data.opened_by.twitch_name.toLowerCase() : null;
  return { players, opener };
}

/**
 * The tournament's restreamers on Mido's House (login → language), and the
 * channels Mido's House already gives for each race (by room, or by start.gg set
 * and start time).
 */
function midosHouseRestreams(tournament) {
  const languageByLogin = new Map();
  const entries = [...((tournament.midosHouse && tournament.midosHouse.pastRestreams) || []), ...((tournament.midosHouse && tournament.midosHouse.schedule) || [])];
  for (const entry of entries) {
    for (const stream of entry.restreams || []) {
      const login = twitchVods.twitchLogin(stream.url) || twitchVods.twitchLogin(stream.sourceUrl);
      if (login && !languageByLogin.has(login)) languageByLogin.set(login, stream.language);
    }
  }
  const knownFor = race => {
    const start = new Date(race.startedAt).getTime();
    return new Set(entries
      .filter(e => (e.roomUrl && roomPath(e.roomUrl) === roomPath(race.url))
        || (race.startggSetId && String(e.startggSetId) === String(race.startggSetId) && Math.abs(new Date(e.startAt).getTime() - start) < SAME_RACE_MS))
      .flatMap(e => (e.restreams || []).map(s => twitchVods.twitchLogin(s.url) || twitchVods.twitchLogin(s.sourceUrl)))
      .filter(Boolean));
  };
  return { languageByLogin, knownFor };
}

function fitsTournament(title, tournament) {
  const mh = tournament.midosHouse || {};
  return !mh.series || titleFitsEvent(title, mh.series, mh.event, mh.site);
}

function setRestream(race, login, fields) {
  race.restreams = race.restreams || [];
  let entry = race.restreams.find(s => twitchVods.twitchLogin(s.url) === login);
  if (!entry) {
    entry = { url: channelUrl(login) };
    race.restreams.push(entry);
  }
  Object.assign(entry, fields);
  if (entry.vodUrl) delete entry.vodGoneAt;
  return entry;
}

/**
 * Twitch channels that restreamed a race of each tournament (tournament id → logins):
 * looked up again for its other races, so a restream seen live once is found on later races
 * too, and a race missed live gets its VOD all the same.
 */
async function tournamentRestreamers(tournamentIds) {
  const byTournament = new Map();
  if (!tournamentIds.length) return byTournament;
  const races = await Race.find({ tournamentId: { $in: tournamentIds }, 'restreams.url': /twitch\.tv\//i })
    .select('tournamentId restreams.url').lean();
  for (const race of races) {
    const key = String(race.tournamentId);
    if (!byTournament.has(key)) byTournament.set(key, new Set());
    race.restreams.forEach(st => {
      const login = twitchVods.twitchLogin(st.url);
      if (login) byTournament.get(key).add(login);
    });
  }
  return new Map([...byTournament].map(([key, logins]) => [key, [...logins]]));
}

// Twitch category of each tournament's game (tournament id → game_id)
async function gameCategories(tournaments) {
  const gameIds = [...new Set([...tournaments.values()].map(c => c.tournament.game).filter(Boolean).map(String))];
  const games = gameIds.length ? await Game.find({ _id: { $in: gameIds } }).select('integrations.twitch.categoryId').lean() : [];
  const byGame = new Map(games.map(g => [String(g._id), g.integrations && g.integrations.twitch && g.integrations.twitch.categoryId]));
  return new Map([...tournaments].map(([id, c]) => [id, byGame.get(String(c.tournament.game)) || null]).filter(([, category]) => category));
}

/**
 * Channels live now (login → stream) in the Twitch categories of running races: the
 * category of their game, and those their players stream in (a randomizer is often
 * streamed under the original game). Players' own channels are left in, the caller skips them.
 */
async function liveInCategories(livePending, categoryByTournament) {
  if (!livePending.length) return new Map();
  const categories = new Set(livePending.map(p => categoryByTournament.get(String(p.race.tournamentId))).filter(Boolean));
  const playerLogins = [...new Set(livePending.flatMap(p => [...p.own]))];
  if (playerLogins.length) {
    for (const stream of (await twitchVods.getLiveStreams(playerLogins)).values()) {
      if (stream.game_id) categories.add(String(stream.game_id));
    }
  }
  const streams = new Map();
  for (const category of categories) {
    for (const stream of await twitchVods.getCategoryStreams(category)) streams.set(stream.user_login.toLowerCase(), stream);
  }
  return streams;
}

// Running races, and finished ones still within reach of their past broadcast
async function findRestreams(opts, stats) {
  const { dryRun, days, recheck } = opts;
  const now = Date.now();
  const races = (await Race.find({
    tournamentId: tournamentFilter(opts),
    url: /^\/[^/]+\/[^/]+$/,
    $or: [
      { status: { $in: LIVE_STATUSES } },
      // Twitch keeps past broadcasts 60 days at most
      { status: 'finished', startedAt: { $gte: new Date(now - Math.min(days, 60) * 24 * 3600 * 1000) } }
    ]
  }).select('_id url status startedAt endedAt startggSetId tournamentId restreams restreamSearchedAt').lean())
    .filter(r => LIVE_STATUSES.includes(r.status) || recheck
      || !r.restreamSearchedAt || new Date(r.restreamSearchedAt).getTime() < new Date(r.endedAt || r.startedAt).getTime() + RETRY_AFTER_END_MS);
  if (!races.length) return;
  console.log(`\n🏁 ${races.length} race(s) de tournoi à chercher`);

  const tournaments = new Map((await Tournament.find({ _id: { $in: [...new Set(races.map(r => String(r.tournamentId)))] } })
    .select('_id name game midosHouse.site midosHouse.series midosHouse.event midosHouse.pastRestreams midosHouse.schedule').lean())
    .map(t => [String(t._id), { tournament: t, ...midosHouseRestreams(t) }]));
  const restreamersByTournament = await tournamentRestreamers([...tournaments.keys()]);

  // Each race's players and the channels that may restream it
  const pending = [];
  for (const race of races) {
    const context = tournaments.get(String(race.tournamentId));
    if (!context) continue;
    await sleep(RACETIME_DELAY_MS);
    try {
      const { players, opener } = await getRoom(race.url);
      const own = new Set(players.map(p => p.twitchName).filter(Boolean));
      const known = context.knownFor(race);
      const done = new Set((race.restreams || []).filter(s => s.vodUrl).map(s => twitchVods.twitchLogin(s.url)));
      const channels = [...new Set([...context.languageByLogin.keys(), ...COMMUNITY_RESTREAMERS, opener].filter(Boolean))]
        .filter(login => !own.has(login) && !known.has(login) && !done.has(login));
      // Channels already found for this race (live, VOD still to link) or for another race of the tournament
      const found = (race.restreams || []).map(st => twitchVods.twitchLogin(st.url)).filter(Boolean);
      const extra = [...found, ...(restreamersByTournament.get(String(race.tournamentId)) || [])]
        .filter(login => !own.has(login) && !known.has(login) && !done.has(login) && !channels.includes(login));
      pending.push({ race, context, players, own, known, done, channels: [...channels, ...new Set(extra)] });
    } catch (error) {
      console.log(`   ❌ ${race.url} : ${error.message}`);
      stats.errors++;
    }
  }

  const categoryByTournament = await gameCategories(tournaments);
  // Running races: any channel live in the game's Twitch categories may be restreaming them
  const live = new Map();
  try {
    for (const [login, stream] of await liveInCategories(pending.filter(p => LIVE_STATUSES.includes(p.race.status)), categoryByTournament)) {
      live.set(login, stream);
      for (const p of pending) {
        if (!LIVE_STATUSES.includes(p.race.status) || p.channels.includes(login)) continue;
        if (p.own.has(login) || p.known.has(login) || p.done.has(login)) continue;
        if (titleNamesRace(stream.title, p.players.map(pl => pl.names)) && fitsTournament(stream.title, p.context.tournament)) p.channels.push(login);
      }
    }
  } catch (error) {
    console.log(`   ❌ Catégories Twitch : ${error.message}`);
    stats.errors++;
  }

  const logins = [...new Set(pending.flatMap(p => p.channels))];
  const userIds = logins.length ? await twitchVods.getUserIds(logins) : new Map();
  const liveLogins = [...new Set(pending.filter(p => LIVE_STATUSES.includes(p.race.status)).flatMap(p => p.channels))].filter(login => !live.has(login));
  if (liveLogins.length) for (const [login, stream] of await twitchVods.getLiveStreams(liveLogins)) live.set(login, stream);
  const archivesByLogin = new Map();
  const getArchives = async login => {
    if (!archivesByLogin.has(login)) {
      archivesByLogin.set(login, userIds.has(login) ? await twitchVods.getArchives(userIds.get(login)) : []);
    }
    return archivesByLogin.get(login);
  };
  // Past broadcasts of the week in a category, read once per run
  const archivesByCategory = new Map();
  const getCategoryArchives = async category => {
    if (!archivesByCategory.has(category)) {
      archivesByCategory.set(category, await twitchVods.getCategoryArchives(category).catch(error => {
        console.log(`   ❌ Rediffusions de la catégorie ${category} : ${error.message}`);
        stats.errors++;
        return [];
      }));
    }
    return archivesByCategory.get(category);
  };

  for (const { race, context, players, own, known, channels } of pending) {
    const isLive = LIVE_STATUSES.includes(race.status);
    let found = 0;
    for (const login of channels) {
      let title;
      let vodUrl = null;
      let languageCode;
      if (isLive) {
        const stream = live.get(login);
        if (!stream) continue;
        title = stream.title;
        languageCode = stream.language;
      } else {
        const archive = twitchVods.findArchive(await getArchives(login), race.startedAt);
        if (!archive) continue;
        title = archive.video.title;
        vodUrl = archive.url;
        languageCode = archive.video.language;
      }
      if (!titleNamesRace(title, players.map(p => p.names)) || !fitsTournament(title, context.tournament)) continue;
      setRestream(race, login, {
        language: context.languageByLogin.get(login) || LANGUAGE_NAMES[languageCode] || undefined,
        title,
        ...(vodUrl ? { vodUrl } : {})
      });
      found++;
      console.log(`   📺 ${race.url} : ${login}${isLive ? ' (live)' : ''} « ${title} »`);
    }
    // Finished without a restream VOD: a broadcast of the week in the game's category that
    // covers the race start and names its players (a channel no one knew, missed live)
    const category = categoryByTournament.get(String(race.tournamentId));
    if (!isLive && !found && category && !(race.restreams || []).some(s => s.vodUrl)
      && Date.now() - new Date(race.startedAt).getTime() < CATEGORY_ARCHIVES_MS) {
      for (const video of await getCategoryArchives(category)) {
        const login = String(video.user_login || '').toLowerCase();
        if (!login || own.has(login) || known.has(login)) continue;
        const archive = twitchVods.findArchive([video], race.startedAt);
        if (!archive || !titleNamesRace(video.title, players.map(p => p.names)) || !fitsTournament(video.title, context.tournament)) continue;
        setRestream(race, login, {
          language: context.languageByLogin.get(login) || LANGUAGE_NAMES[video.language] || undefined,
          title: video.title,
          vodUrl: archive.url
        });
        found++;
        console.log(`   📺 ${race.url} : ${login} (catégorie) « ${video.title} »`);
      }
    }
    stats.races++;
    stats.restreams += found;
    if (!dryRun) {
      const $set = { restreams: race.restreams || [] };
      if (!isLive) $set.restreamSearchedAt = new Date();
      await Race.updateOne({ _id: race._id }, { $set });
    }
  }
}

// Highlights and uploads of the tournaments' restreamers (and community channels) for older races without a restream VOD
async function findHighlights(opts, stats) {
  const { dryRun, days } = opts;
  const since = new Date(Date.now() - days * 24 * 3600 * 1000);
  const races = await Race.find({
    tournamentId: tournamentFilter(opts),
    status: 'finished',
    url: /^\/[^/]+\/[^/]+$/,
    startedAt: { $gte: since }
  }).select('_id url startedAt startggSetId tournamentId restreams entrants.userName').lean();
  const tournaments = await Tournament.find({ _id: { $in: [...new Set(races.map(r => String(r.tournamentId)))] } })
    .select('_id name midosHouse.site midosHouse.series midosHouse.event midosHouse.pastRestreams midosHouse.schedule').lean();
  if (!tournaments.length) return;

  const contexts = tournaments.map(t => ({ tournament: t, ...midosHouseRestreams(t) }));
  const logins = [...new Set([...contexts.flatMap(c => [...c.languageByLogin.keys()]), ...COMMUNITY_RESTREAMERS])];
  const userIds = await twitchVods.getUserIds(logins);
  const videosByLogin = new Map();
  for (const login of logins) {
    videosByLogin.set(login, userIds.has(login) ? await twitchVods.getKeptVideos(userIds.get(login)) : []);
  }
  console.log(`\n✂️  Temps forts : ${[...videosByLogin.values()].reduce((n, v) => n + v.length, 0)} vidéo(s) gardée(s) sur ${videosByLogin.size} chaîne(s)`);

  const used = new Set();
  for (const context of contexts) {
    const tournamentRaces = races.filter(r => String(r.tournamentId) === String(context.tournament._id));
    // racetime.gg names only: the Twitch channels would take one call per race
    const playersOf = race => (race.entrants || []).map(e => [e.userName].filter(Boolean));
    const touched = new Set();
    for (const login of new Set([...context.languageByLogin.keys(), ...COMMUNITY_RESTREAMERS])) {
      for (const video of videosByLogin.get(login) || []) {
        if (used.has(video.id) || !fitsTournament(video.title, context.tournament)) continue;
        const created = new Date(video.created_at).getTime();
        const matching = tournamentRaces.filter(race => {
          const start = new Date(race.startedAt).getTime();
          return created > start - SAME_RACE_MS && created < start + HIGHLIGHT_MAX_DELAY_MS
            && titleNamesRace(video.title, playersOf(race));
        });
        // The same players met twice within the delay: no way to tell which race
        if (matching.length !== 1) continue;
        const race = matching[0];
        const own = new Set((race.entrants || []).map(e => String(e.userName || '').toLowerCase()));
        if (own.has(login) || context.knownFor(race).has(login)) continue;
        if ((race.restreams || []).some(s => s.vodUrl && twitchVods.twitchLogin(s.url) === login)) continue;
        used.add(video.id);
        const language = context.languageByLogin.get(login) || LANGUAGE_NAMES[video.language] || undefined;
        setRestream(race, login, { language, title: video.title, vodUrl: video.url });
        touched.add(race);
        stats.highlights++;
        console.log(`   ✂️  ${race.url} : ${login} « ${video.title} »`);
      }
    }
    if (!dryRun) {
      for (const race of touched) await Race.updateOne({ _id: race._id }, { $set: { restreams: race.restreams } });
    }
  }
}

// YouTube videos linked to a restream, Mido's House's and those found here
function youtubeVideoIds(tournaments, races) {
  const streams = [...tournaments.flatMap(t => ((t.midosHouse && t.midosHouse.pastRestreams) || []).flatMap(r => r.restreams || [])),
    ...races.flatMap(r => r.restreams || [])];
  return new Set(streams.flatMap(s => [youtube.videoId(s.vodUrl), youtube.videoId(s.url), youtube.videoId(s.sourceUrl)]).filter(Boolean));
}

// Restreams archived on YouTube, on the channels the discovery kept (scripts/discover-youtube-restreamers.js)
async function findYoutubeRestreams(opts, stats) {
  const { dryRun, days } = opts;
  const since = new Date(Date.now() - Math.max(days, YOUTUBE_MIN_DAYS) * 24 * 3600 * 1000);
  const lateSince = new Date(Math.min(since.getTime(), Date.now() - LATE_UPLOAD_DAYS * 24 * 3600 * 1000));
  const known = await YoutubeChannel.find({ status: 'accepted' }).lean();
  if (!known.length) return;
  const allRaces = await Race.find({
    tournamentId: tournamentFilter(opts),
    status: 'finished',
    url: /^\/[^/]+\/[^/]+$/,
    startedAt: { $gte: lateSince }
  }).select('_id url startedAt endedAt tournamentId matchId tiebreak restreams entrants.userName').lean();
  const races = allRaces.filter(r => r.startedAt >= since);
  if (!races.length) return;
  const tournaments = await Tournament.find({ _id: { $in: [...new Set(allRaces.map(r => String(r.tournamentId)))] } })
    .select('_id name description matches.raceUrl matches.raceUrls matches.player1.name matches.player2.name midosHouse.site midosHouse.series midosHouse.event midosHouse.pastRestreams').lean();
  if (!tournaments.length) return;
  // The Challonge match of each race, and its group
  const groupOf = new Map((await Match.find({ _id: { $in: [...new Set(allRaces.map(r => r.matchId && String(r.matchId)).filter(Boolean))] } })
    .select('_id groupId').lean()).map(m => [String(m._id), m.groupId]));
  allRaces.forEach(r => {
    if (!r.matchId) return;
    r.match = String(r.matchId);
    r.group = groupOf.get(r.match) || null;
  });
  const byRoom = new Map(allRaces.map(r => [roomPath(r.url), r]));
  const byId = new Map(tournaments.map(t => [String(t._id), t]));
  const racesOf = new Map();
  allRaces.forEach(r => {
    r.tournament = byId.get(String(r.tournamentId));
    racesOf.set(String(r.tournamentId), (racesOf.get(String(r.tournamentId)) || []).concat([r]));
  });
  const index = raceIndex(races);
  const used = youtubeVideoIds(tournaments, allRaces);

  const channels = await youtube.getChannels(known.map(c => c.channelId));
  const oldest = new Date(Math.min(...races.map(r => new Date(r.startedAt).getTime())) - SAME_RACE_MS);
  const touched = new Set();
  let videos = 0;
  for (const doc of known) {
    const channel = channels.get(doc.channelId);
    if (!channel) continue;
    const uploads = await youtube.getUploads(channel, oldest);
    videos += uploads.length;
    const link = (race, video, vodUrl) => {
      const audio = String(video.snippet.defaultAudioLanguage || video.snippet.defaultLanguage || '').split('-')[0];
      race.restreams = race.restreams || [];
      let entry = race.restreams.find(st => st.url === youtube.channelUrl(channel.id));
      if (entry && entry.vodUrl) return;
      if (!entry) {
        entry = { url: youtube.channelUrl(channel.id) };
        race.restreams.push(entry);
      }
      Object.assign(entry, { language: doc.language || LANGUAGE_NAMES[audio] || undefined, title: video.snippet.title, vodUrl, channel: channel.title });
      delete entry.vodGoneAt;
      touched.add(race);
      stats.youtube++;
      console.log(`   ▶️  ${race.url} : ${channel.title} « ${video.snippet.title} »`);
    };
    for (const video of uploads) {
      if (used.has(video.id)) continue;
      const found = matchVideo(video, index, channel);
      if (!found.length) continue;
      used.add(video.id);
      for (const { race, vodUrl } of found) link(race, video, vodUrl);
    }
    // Restreams of a schedule (SpeedGaming...) uploaded months later, too late for matchVideo:
    // to the tournament the title names best, none on a tie
    const best = new Map();
    const late = uploads.filter(v => !used.has(v.id));
    const taken = new Set(allRaces.filter(r => (r.restreams || []).some(st => st.url === youtube.channelUrl(channel.id) && st.vodUrl))
      .map(r => roomPath(r.url)));
    for (const tournament of late.length ? tournaments : []) {
      for (const found of matchScheduleUploads(tournament, late, doc.language, { races: racesOf.get(String(tournament._id)), taken })) {
        const current = best.get(found.video.id);
        if (!current || found.score > current.score) best.set(found.video.id, found);
        else if (found.score === current.score) current.tie = true;
      }
    }
    for (const { roomUrl, video, tie } of best.values()) {
      const race = byRoom.get(roomPath(roomUrl));
      if (tie || !race) continue;
      used.add(video.id);
      link(race, video, `https://www.youtube.com/watch?v=${video.id}`);
    }
    // Saved channel by channel: the quota may run out on the next one
    if (!dryRun) {
      for (const race of touched) await Race.updateOne({ _id: race._id }, { $set: { restreams: race.restreams } });
    }
    touched.clear();
  }
  console.log(`\n▶️  YouTube : ${videos} vidéo(s) sur ${channels.size} chaîne(s)`);
}

// VODs deleted since they were found: the link goes, the channel stays. `videoId` reads the
// site's video id in a link, `isDue` tells the ones to check now, `getOnline` those still there
async function checkVods(opts, stats, { site, videoId, isDue = () => true, getOnline }) {
  const { dryRun } = opts;
  const races = await Race.find({ 'restreams.vodUrl': { $type: 'string' }, ...(opts.tournaments.length ? { tournamentId: tournamentFilter(opts) } : {}) }).select('_id restreams').lean();
  const ids = new Set(races.flatMap(r => r.restreams).map(s => videoId(s.vodUrl)).filter(id => id && isDue(id)));
  if (!ids.size) return;

  const online = await getOnline([...ids]);
  console.log(`\n🔎 VOD de restreams vérifiées sur ${site} : ${ids.size}, encore en ligne : ${online.size}`);
  for (const race of races) {
    let gone = 0;
    for (const stream of race.restreams) {
      const id = videoId(stream.vodUrl);
      if (!ids.has(id) || online.has(id)) continue;
      delete stream.vodUrl;
      stream.vodGoneAt = new Date();
      gone++;
    }
    if (!gone) continue;
    stats.vodsGone += gone;
    if (!dryRun) await Race.updateOne({ _id: race._id }, { $set: { restreams: race.restreams } });
  }
}

async function main() {
  const opts = parseArgs();
  if (opts.dryRun) console.log('📋 Mode DRY-RUN : rien n’est écrit en base');

  await connectDB();
  const stats = { races: 0, restreams: 0, highlights: 0, youtube: 0, vodsGone: 0, errors: 0 };

  // Each step on its own: YouTube out of quota must not stop the search on Twitch
  const step = async (label, run) => {
    try {
      await run();
    } catch (error) {
      console.log(`   ❌ ${label} : ${(error.response && error.response.data && error.response.data.error && error.response.data.error.message) || error.message}`);
      stats.errors++;
    }
  };
  await step('VOD Twitch', () => checkVods(opts, stats, {
    site: 'Twitch', videoId: twitchVods.videoId, getOnline: twitchVods.getExistingVideoIds
  }));
  if (!opts.youtubeOnly) {
    await step('Twitch', () => findRestreams(opts, stats));
    if (opts.highlights) await step('Temps forts Twitch', () => findHighlights(opts, stats));
  }
  if (youtube.hasKey()) {
    const now = Date.now();
    await step('VOD YouTube', () => checkVods(opts, stats, {
      site: 'YouTube',
      videoId: youtube.videoId,
      isDue: id => opts.tournaments.length > 0 || youtube.isCheckDue(id, now),
      getOnline: async ids => new Set((await youtube.getVideos(ids)).keys())
    }));
    await step('YouTube', () => findYoutubeRestreams(opts, stats));
  }

  console.log('\n📊 Résumé restreams Twitch et YouTube');
  console.log(`Races cherchées : ${stats.races}`);
  console.log(`Restreams trouvés : ${stats.restreams}`);
  console.log(`Temps forts trouvés : ${stats.highlights}`);
  console.log(`Restreams trouvés sur YouTube : ${stats.youtube}`);
  console.log(`VOD supprimées par Twitch ou YouTube : ${stats.vodsGone}`);
  console.log(`Erreurs : ${stats.errors}`);

  await mongoose.disconnect();
  if (stats.errors) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
