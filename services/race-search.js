/**
 * Races found by text (/api/search). The name, goal, info and category of every race are
 * kept in memory, where a search takes a tenth of a second: MongoDB, which has no index
 * for a piece of text, read the whole collection each time, for one to three seconds.
 */
const { setImmediate: nextTurn } = require('node:timers/promises');
const { whenConnected } = require('../config/database');
const { staleCache } = require('../helpers/stale-cache');
const { Race } = require('../models');

const FIELDS = { name: 1, goal: 1, info: 1, category: 1, games: 1, startedAt: 1 };
const BATCH_SIZE = 1000;
// All the races are read again once a day, which drops the deleted ones
const RELOAD_EVERY = 24 * 60 * 60 * 1000;
// Before a search, at most once a minute, those changed since the last time are read, and
// a little before: the games of a race are written without changing its updatedAt
// (helpers/multiworld-races.js)
const REFRESH_EVERY = 60 * 1000;
const REFRESH_MARGIN = 10 * 60 * 1000;
// Races looked at in one go: other requests are answered in between. Not fewer, since the
// search then waits for its turn again
const SLICE = 40000;

// What a result shows
const RESULT_FIELDS = {
  name: 1, category: 1, games: 1, multiworld: 1, goal: 1, status: 1, startedAt: 1,
  entrantCount: { $size: { $ifNull: ['$entrants', []] } }
};

function raceEntry(race) {
  return {
    // The driver writes an id in twelve pieces that all stay in memory: a copy is one
    // text, five times smaller
    id: Buffer.from(String(race._id), 'latin1').toString('latin1'),
    // 0 without a date: last
    time: Number(race.startedAt) || 0,
    text: [race.name, race.goal, race.info, race.category].filter(Boolean).join('\n'),
    category: race.category,
    games: race.games
  };
}

const latestFirst = (entries) => entries.sort((a, b) => b.time - a.time);

/** What the searches use: every entry, latest race first, and by id to find a changed one. */
function indexEntries(entries) {
  return { entries: latestFirst(entries), byId: new Map(entries.map((entry) => [entry.id, entry])) };
}

/**
 * Puts the changed and the new races in, without going through all the others: the first
 * search of each minute waits for it. They are sorted again only when a date has changed.
 */
function updateEntries(texts, changed) {
  // A copy: the searches under way go on with their list
  const entries = [...texts.entries];
  let inOrder = true;
  for (const entry of changed) {
    const known = texts.byId.get(entry.id);
    if (known?.time !== entry.time) inOrder = false;
    if (known) {
      Object.assign(known, entry);
    } else {
      entries.push(entry);
      texts.byId.set(entry.id, entry);
    }
  }
  texts.entries = inOrder ? entries : latestFirst(entries);
}

/**
 * The races whose text matches, or played in one of these categories or games: the ids of
 * one page of them, in the order of the entries, and how many there are in all.
 */
async function findEntries(entries, { regex, categories = [], offset = 0, limit = Infinity }) {
  const wanted = new Set(categories);
  const ids = [];
  let count = 0;
  for (let i = 0; i < entries.length; i += 1) {
    if (i && i % SLICE === 0) await nextTurn();
    const { id, text, category, games } = entries[i];
    const matches = regex.test(text)
      || (wanted.size && (wanted.has(category) || games?.some((game) => wanted.has(game))));
    if (!matches) continue;
    if (count >= offset && count < offset + limit) ids.push(id);
    count += 1;
  }
  return { ids, count };
}

async function readEntries(filter) {
  const entries = [];
  // The documents of a batch at once: one by one, they take twice as long
  const cursor = Race.collection.find(filter, { projection: FIELDS, batchSize: BATCH_SIZE });
  while (await cursor.hasNext()) {
    for (const race of cursor.readBufferedDocuments()) entries.push(raceEntry(race));
  }
  return entries;
}

const raceTexts = staleCache('the race texts', async () => {
  const readAt = Date.now();
  return { ...indexEntries(await readEntries({})), readAt };
}, RELOAD_EVERY);

async function currentEntries() {
  const texts = await raceTexts.get();
  const { readAt } = texts;
  if (Date.now() - readAt >= REFRESH_EVERY) {
    // Set first: searches made meanwhile do not read the same races
    texts.readAt = Date.now();
    try {
      updateEntries(texts, await readEntries({ updatedAt: { $gte: new Date(readAt - REFRESH_MARGIN) } }));
    } catch (error) {
      texts.readAt = readAt;
      throw error;
    }
  }
  return texts.entries;
}

/** One page of the races found, latest first, and how many there are in all. */
async function searchRaces(search) {
  const { ids, count } = await findEntries(await currentEntries(), search);
  const races = ids.length ? await Race.find({ _id: { $in: ids } }, RESULT_FIELDS).lean() : [];
  const byId = new Map(races.map((race) => [String(race._id), race]));
  return { races: ids.map((id) => byId.get(id)).filter(Boolean), count };
}

// Read once MongoDB is connected, after the lists that the first pages wait for. Not in
// development, where they come from a remote database at each restart: the first search
// reads them
if (process.env.NODE_ENV === 'production') whenConnected(() => setTimeout(raceTexts.keepReady, 10000));

module.exports = { searchRaces, raceEntry, indexEntries, updateEntries, findEntries };
