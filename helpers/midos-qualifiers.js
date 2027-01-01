/**
 * Tournaments of Mido's House that open with weeks of qualifiers, their bracket being drawn
 * on start.gg afterwards (scripts/sync-midos-qualifiers.js): which ones, the official
 * standings read from the event's Entrants page, and the bracket that continues them.
 */

const { removeTags } = require('./remove-tags');

const DAY_MS = 24 * 3600 * 1000;
// The bracket opens around the date announced
const BRACKET_WINDOW_MS = 45 * DAY_MS;
// Players leave the standings one by one as they opt out: a list this much shorter is
// another list (the players signed up for the bracket, a page half built)
const MIN_KEPT_SHARE = 0.7;

/**
 * By Mido's House event, "<series>/<event>":
 *   - bracketStart: Mido's House lists the players signed up for the bracket from then on,
 *     and no longer everyone who raced: the standings stop there;
 *   - minFinished: races to finish to be eligible;
 *   - cuts: last rank going to each tournament, best one first;
 *   - bracket: whether a start.gg event of the game, by its name, is the main bracket.
 */
const EVENTS = {
  's/10': {
    gameId: 'oot',
    name: 'Ocarina of Time Randomizer: Standard Tournament Season 10',
    bracketStart: '2027-02-01T18:59:00Z',
    minFinished: 5,
    cuts: [{ rank: 32, name: 'Main Tournament' }, { rank: 96, name: 'Challenge Cup' }],
    bracket: name => /\b(?:season|s)\s*10\b/i.test(name) && !/\b(?:challenge|multiworld|league|scrubs?)\b/i.test(name)
  }
};

const decode = text => String(text)
  .replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/gi, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * The qualifier table of an event's Entrants page: [{ rank, name, userId, midosUserId,
 * entered, finished, points }]. A player with an account on the site is linked to it, the
 * others to their racetime.gg profile, which gives their `userId`. Empty before the first race.
 */
function parseStandings(html) {
  const page = String(html);
  const headers = [...page.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(m => removeTags(m[1]).trim());
  const column = name => headers.indexOf(name);
  const columns = {
    rank: column('Qualifier Rank'), player: column('Runner'), entered: column('Qualifiers Entered'),
    finished: column('Qualifiers Finished'), points: column('Qualifier Points')
  };
  if (Object.values(columns).some(i => i < 0)) return [];

  const standings = [];
  for (const [, row] of page.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1]);
    if (cells.length < headers.length) continue;
    const text = key => decode(removeTags(cells[columns[key]])).trim();
    const number = key => (text(key) === '' ? NaN : Number(text(key)));
    const link = cells[columns.player].match(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/);
    const entry = {
      rank: number('rank'),
      name: link ? decode(removeTags(link[2])).trim() : text('player'),
      userId: link?.[1].match(/^https:\/\/racetime\.gg\/user\/([A-Za-z0-9]+)/)?.[1] || null,
      midosUserId: link?.[1].match(/^\/user\/(\d+)$/)?.[1] || null,
      entered: number('entered'),
      finished: number('finished'),
      points: number('points')
    };
    if (entry.name && [entry.rank, entry.entered, entry.finished, entry.points].every(Number.isFinite)) standings.push(entry);
  }
  return standings;
}

// racetime.gg account on a player's public profile page
function parseRacetimeAccount(html) {
  return String(html).match(/href="https:\/\/racetime\.gg\/user\/([A-Za-z0-9]+)/)?.[1] || null;
}

// The standings to store: the ones just read, unless they are not the same list any more
function keepStandings(stored, fresh) {
  const before = stored || [];
  return fresh.length && fresh.length >= before.length * MIN_KEPT_SHARE ? fresh : before;
}

/**
 * The event of EVENTS whose bracket a start.gg event is, or null: same game, around the date
 * announced, and named as its main bracket.
 */
function eventOfBracket({ name, gameId, startDate }) {
  const at = new Date(startDate || NaN).getTime();
  const found = Object.entries(EVENTS).find(([, config]) => config.gameId === gameId
    && Math.abs(at - new Date(config.bracketStart).getTime()) <= BRACKET_WINDOW_MS
    && config.bracket(String(name || '')));
  return found ? found[0] : null;
}

/**
 * Filter of the tournament a start.gg event is saved on: the one of its qualifiers when it is
 * their bracket, so that the page keeps its address and its races, else its own.
 */
async function bracketFilter(Tournament, { startggId, name, gameId, startDate }) {
  const own = { startggId };
  const event = eventOfBracket({ name, gameId, startDate });
  if (!event || await Tournament.exists(own)) return own;
  const qualifiers = await Tournament.findOne({ 'qualifiers.event': event, startggId: null }).select('_id').lean();
  return qualifiers ? { _id: qualifiers._id } : own;
}

module.exports = { EVENTS, parseStandings, parseRacetimeAccount, keepStandings, eventOfBracket, bracketFilter };
