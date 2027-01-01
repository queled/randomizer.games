/**
 * Whether a live stream plays a randomizer: Twitch has no category for them, they are
 * streamed among everything else played of each game.
 *
 * The title is what streamers keep up to date: a word of randomizers in it is a proof. Tags
 * stay from one stream to the next whatever is played, and some words belong to any race:
 * these are only signs. One is enough for a game mostly streamed randomized, the others need
 * two, and a title naming a run of the original game overrules them.
 */

// A term starts and ends where letters and digits do, in any alphabet ("abc" is not in
// "xabc"). Terms are regex sources where a space stands for any way of joining two words:
// "two words", "two-words", "twowords"
const words = (...terms) => new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${terms.join('|').replace(/ /g, '[\\s_-]*')})(?![\\p{L}\\p{N}])`, 'giu'
);

// Multiworld, its platforms, and Archipelago as it gets spelled or punned on ("Xpelago")
const MULTIWORLD_TERMS = [/multi[\s-]?world\p{L}*/giu, /a[rc]{1,2}h?[iey]p[a-z]{1,5}l[a-z]{0,3}go\p{L}*/giu, words('archis?', '\\p{L}{2,}pelagos?', 'sekai link')];

// Said of a randomizer in any category
const RANDOMIZER_TERMS = [
  ...MULTIWORLD_TERMS,
  /random(?:i[sz]|a[iy]z)er\p{L}*|map ?rando\p{L}*/giu,
  /ランダマイ[ザズ]|рандоми?[зс]|рандомайз|랜덤마이저|랜더마이저/giu,
  // "AbcRando", "ABC2rando", "ABC Rando", but not the Romance gerunds in "-rando"
  /[\p{L}\p{N}]Randos?(?!\p{Ll})|\p{N}randos?(?!\p{L})|(?<![\p{L}\p{N}])\p{Lu}{2,}\p{N}* [Rr]andos?(?![\p{L}\p{N}])/gu,
  words(
    '(?:multi|duo|trio|co op|team) randos?', 'rando (?:race|run|seed)s?', 'rando locke', 'random (?:nuz)?locke', 'nuz locke random',
    'randovania', 'bio rand', 'plandos?', 'spoiler logs?'
  ),
  // Challenges always played on a randomized game
  words('iron mon', 'rogue mon')
];

// Said of a randomizer too, under a game known to have one: these have other meanings
const TERMS_OF_A_GAME = [
  /random(?:i[sz]|a[iy]z)\p{L}*/giu,
  // "RandoAbc"
  /(?<![\p{L}\p{N}])[Rr]ando\p{Lu}\p{L}*/gu,
  words(
    'r[aä]nd[oö]s?', 'randoing', 'death links?', '\\p{L}{3,}sanity(?<!insanity|twinsanity|silksanity)',
    '(?:\\p{N}+ ?k?|thousand|more|few|missing|last|async|doing|getting|finding) checks', 'nightmare seeds?'
  )
];

// Said of Archipelago, in capitals; some games have their own "AP", most often after a number
const ARCHIPELAGO_SHORT = /(?<![\p{L}\p{N}]|\p{N}\s?[kK]?\s)AP(?![\p{L}\p{N}/])/gu;
const GAMES_WITH_THEIR_AP = new Set(['dota2', 'ff10', 'ff10hr', 'ffx2hr', 'ffta', 'ffta2gotr', 'gw2', 'hots', 'lol', 'tt', 'ut']);
// Online games where the champions and their items get "randomized"
const GAMES_THAT_DRAW = new Set(['dota2', 'hots', 'lol']);

// What a game's players call its randomizer: acronyms, modes, tools, tournaments. The
// racetime.gg category of the sheet is added to them
const GAME_TERMS = {
  alttp: [
    'alttpr', 'lttpr', 'z3r', 'cross keys\\d*', 'x keys\\d*', 'cabook\\p{L}*', 'cas(?:ual)? (?:\\p{L}+ )?(?:boots|bookey)', 'ad keys', 'influ keys', 'pleb keys\\p{L}*',
    'enemizer\\p{L}*', 'mc boss', '(?:criss|double) cross\\p{L}*', 'x?d?cross hunt', 'xd hunt\\+?', 'step ladder\\p{L}*', 'pots and bones', 'triforce hunt', 'hmg', 'tfl',
    'doors (?:\\d|league)', 'bunday', 'festive', 'mw',
    'mystery(?! (?:game|gift|box|item|stream))'
  ],
  cv2sq: ['cv2r', 'simon claus'],
  ct: ['jets of time', 'ctjot'],
  dk64: ['dk64r', 'blzr', 'klungo.?s brew', 'kevin'],
  dw: ['dwr', 'hurtmost'],
  ff: ['ffr', 'ff1r'],
  ff4: ['free enterprise', 'ff4fe'],
  ff5: ['ffvr', 'ffvcd', 'career day'],
  ff6: ['ff6wc', 'ff6r', 'worlds collide', 'beyond chaos', 'atma series', 'pk scramble'],
  kh2fm: ['kh2r', 'kh2fmr', 'fresh faces?', 'birthday shuffler'],
  ladx: ['ladxr', 'criss cross\\p{L}*'],
  m1: ['m1r'],
  mm: ['mmr', 'actorizer'],
  mp: ['mpr', 'mp1r'],
  oot: ['ootr{1,2}', 'zootr', 'scrubs', 'triforce blitz', 'random settings', 'rsl', 'mixed pools'],
  ootmm: ['oot ?[x+&/]? ?mm(?:r)?', 'random settings'],
  pkmnc: ['full item', 'max fir', 'fir', 'kir'],
  pkmne: ['gemerald'],
  pkmnfl: ['kaizo', 'wonka', 'gemerald'],
  sm: ['smr', 'varia', 'mappies?', 'mappy', 'dash', '(?:expert|extreme) challenge', 'monday madness'],
  smb3: ['smb3r'],
  smr: ['smrpgr'],
  smz3: ['smz3r?', 'sm z3', 'shindig'],
  soe: ['evermizer'],
  ss: ['(?<!!)ssr(?! (?:for|=))'],
  sshd: ['sshdr'],
  terranigma: ['terrafluky'],
  tp: ['tpr', 'drehen'],
  tww: ['twwr', 'wwr'],
  twwhd: ['t?wwhdr'],
  upkmn: ['upr', 'universal pok[eé]mon randomizer'],
  z1: ['z1r', 't?loz1r', 'ttp\\d?', 'zora'],
  z2: ['z2r', 'upstarts']
};

// Games most of whose players stream a randomizer, or a good part of them: one sign is enough
const SCENES = new Set([
  'alttp', 'alttpfs', 'smz3', 'oot', 'ootmm', 'mm', 'tp', 'tww', 'twwhd', 'ss', 'z1', 'z2', 'ladx', 'albw', 'oos', 'tmc',
  'sm', 'mzm', 'mf', 'cv2sq', 'sotn', 'dk64', 'pm', 'pmttyd', 'smr', 'smb3', 'ff', 'ff4', 'ff6', 'ffmq', 'kh2fm',
  'dw', 'dmw3', 'soe', 'crystalis', 'pkmnc', 'pkmnfl'
]);

// Words of races, which the original games have too
const RACE_WORDS = words(
  '(?<!ak )(?:s\\d{1,2} )?(?:races|race(?! (?:to|for|against time)))', 'racing (?:with|against|vs)', 'rennen', 'vs\\.? @\\p{L}+', '(?:against|versus|gegen|contre|contra|racing) @\\p{L}+',
  '\\p{L}*ladders?', 'leiter\\p{L}*', '\\p{L}*seeds?', 'weekly', 'weeklies', 's\\d{1,2}', 'tourn(?:ament|ey|oi)s?(?! (?:de|arc))', 'torn(?:eo|eio)s?(?! d[eo])', '\\p{L}*turnier\\p{L}*',
  'qualif\\p{L}*', 'quals?', '(?:semi|quarter) finals?', 'match (?:\\p{L}+ )?(?:vs|against)', 'restreams?', '(?<!en )multis?(?![\\s-]*(?:avec|stream|gam|hunt|joueur|player|speed))',
  // The name of a race room on racetime.gg
  '\\p{L}+-\\p{L}+-(?!20\\d\\d)\\d{4}'
);
// A seed played each on their own time: hardly said of anything else
const ASYNC = words('async');
// Too common to be signs, but they confirm a tag in the category of a game: "random items"
const CONFIRMATION = words('random', 'ap');

// A run of the original game, or another game: a mod, a remake
const ORIGINAL_GAME = words(
  '(?:any|low|max|\\d{2,3}) ?%', 'nmg', 'no major glitches', 'hundo', 'glitchless', 'warpless', 'rta', 'rbo', 'all bosses', 'speed ?runs?', 'speed ?running',
  'vanilla', 'remakes?', 'oot (?:20)?26', 'recomp', 'rom hacks?', 'hacks?', 'fan ?games?', 'first (?:time|playthrough)', 'blind', 'let\'?s play', 'walk ?through', 'play ?through',
  'wr', 'world record', 'pb', 'tas', 'shiny (?:\\p{L}+ )?hunt\\p{L}*', 'shiny dex'
);

// Not played yet: "<randomizer> later", "… before the <randomizer>"
const ANNOUNCED_AFTER = /^[\s)\]:,-]*(?:(?:a bit|maybe|probably|for)\s+)?(?:later|after(?:wards|party)?(?!\s+\p{L})|tomorrow|soon|demain|plus tard|après(?!\s+\p{L})|morgen|später|danach|mañana|luego|después(?!\s+\p{L})|amanhã|depois(?!\s+\p{L})|domani|dopo(?!\s+\p{L}))(?!\p{L})/iu;
const ANNOUNCED_BEFORE = /(?<!\p{L})(?:before|until|till|avant|bis|vor|antes d[eo]l?|prima d[ei]l?)(?:\s+[\p{L}\p{N}']+){0,2}\s*$/iu;
// "… at 8 pm": outside the category of its game, nothing tells whether it has started
const AT_AN_HOUR = /(?<!\p{L})(?:at|@|um|ab|à|às|a las|alle)\s?(?:[01]?\d|2[0-4])(?:[ap]m|h|uhr)?(?![\p{L}\p{N}%])/iu;
// Not played at all: "non-<randomizer>", "without <randomizer>"
const DENIED = /(?<!\p{L})(?:non|not(?:\s+an?)?|without|pas\s+(?:de|du|un)|sans|keine?n?|ohne|sin|sem|senza)[\s-]+$/iu;

// An old stream shown again, which Twitch lists as live
const RERUN = words('re ?runs?', 'replays?', 'rediffusions?', 'not live', '24[/-]7');

// Chat commands lined up in a title ("| !abc ❗def"): they stay there like tags do. One that
// starts the title, belongs to a sentence or stands between two marks (❗abc❗) counts as a word
const LISTED_COMMANDS = /(?<!^\s*)(?:!|[❗❕]\uFE0F?)[\p{L}\p{N}_-]+(?![❗❕])(?=\s*(?:$|[^\p{L}\p{N}\s]))/gu;
const sentenceOf = title => title.replace(LISTED_COMMANDS, ' ');

// Not test(): a global regex would start the next text where it stopped in this one
const has = (text, regex) => text.search(regex) >= 0;

/** Whether a title uses one of the terms about what is played now. `elsewhere`: in the category of another game. */
function saysNow(title, terms, elsewhere = false) {
  if (elsewhere && AT_AN_HOUR.test(title)) return false;
  return terms.some(term => {
    for (const match of title.matchAll(term)) {
      const after = title.slice(match.index + match[0].length);
      const before = title.slice(0, match.index);
      if (!ANNOUNCED_AFTER.test(after) && !ANNOUNCED_BEFORE.test(before) && !DENIED.test(before)) return true;
    }
    return false;
  });
}

// A racetime.gg category whose name is also a Spanish word
const AMBIGUOUS_SLUGS = new Set(['sekirando']);

// What the players of a game ({ id, slugs: racetime.gg categories of its randomizer }) call it
const termsOf = game => [
  ...(GAME_TERMS[game.id] || []),
  ...(game.slugs || []).filter(slug => !AMBIGUOUS_SLUGS.has(slug)).map(slug => slug.replace(/-/g, ' '))
];
// An acronym that means nothing else, whatever the category: 4 letters or more ending in "r"
// (for "randomizer"), or a digit; and the best known mode
const OTHER_MEANINGS = new Set(['ff6r', 'ooer', 'porr']);
const isAcronym = term => !OTHER_MEANINGS.has(term)
  && (/^[a-z]{3,}r$/.test(term) || /^(?=.*\d)[a-z\d]{3,}$/.test(term) || term.startsWith('cross keys'));

const patternOf = terms => (terms.length ? [words(...terms)] : []);

/** The acronyms of the randomizers of these games, in one pattern; `except`: those left out. */
const acronymsOf = (games, except = []) => patternOf(games.flatMap(termsOf).filter(term => isAcronym(term) && !except.includes(term)));

/**
 * What tells a randomizer in the Twitch category of these games. `acronyms`: those of every
 * randomizer, which count in a title only: the category is kept up to date more often than
 * the title, while tags tell of everything the channel plays.
 */
function categoryRules(games, acronyms = []) {
  const terms = [
    ...RANDOMIZER_TERMS,
    ...(games.some(game => GAMES_THAT_DRAW.has(game.id)) ? [] : TERMS_OF_A_GAME),
    ...(games.some(game => GAMES_WITH_THEIR_AP.has(game.id)) ? [] : [ARCHIPELAGO_SHORT]),
    ...patternOf(games.flatMap(termsOf))
  ];
  return { terms, titleTerms: [...terms, ...acronyms], signsNeeded: games.some(game => SCENES.has(game.id)) ? 1 : 2 };
}

/** What tells a randomizer of any of these games in a category that is none of theirs; `except`: what has another meaning there. */
function catchAllRules(games, except) {
  return { terms: [...RANDOMIZER_TERMS, ...TERMS_OF_A_GAME, ARCHIPELAGO_SHORT, ...acronymsOf(games, except)], signsNeeded: 2, elsewhere: true };
}

/** The same anywhere on Twitch: only the words without another meaning. */
function anywhereRules(games) {
  return { terms: [...RANDOMIZER_TERMS, ...acronymsOf(games)], signsNeeded: Infinity, elsewhere: true };
}

/** Map of game id → the pattern of its acronyms, for the games that have one. */
const acronymPatterns = games => new Map(games.flatMap(game => acronymsOf([game]).map(pattern => [game.id, pattern])));

/** Whether a live stream ({ title, tags }) plays a randomizer, by the rules of its category. */
function isRandomizerStream(stream, rules) {
  const title = String(stream.title || '');
  const sentence = sentenceOf(title);
  if (saysNow(sentence, rules.titleTerms || rules.terms, rules.elsewhere)) return true;
  const name = texts => texts.some(text => rules.terms.some(term => has(text, term)));
  // Another game, for now at least
  if (has(sentence, ORIGINAL_GAME) || (rules.elsewhere && name([sentence]))) return false;

  const commands = (title.match(LISTED_COMMANDS) || []).map(command => command.slice(1));
  const named = [name(stream.tags || []), name(commands)].filter(Boolean).length;
  const hinted = has(sentence, RACE_WORDS) || (named && !rules.elsewhere && has(sentence, CONFIRMATION));
  return named + (hinted ? 1 : 0) + (has(sentence, ASYNC) ? 2 : 0) >= rules.signsNeeded;
}

/** Whether a title says it is an old stream shown again. */
const isRerun = title => has(sentenceOf(String(title || '')), RERUN);

/** Whether a title names a run of the original game, or another game. */
const isOriginalGame = title => has(sentenceOf(String(title || '')), ORIGINAL_GAME);

/** Whether a title tells of a multiworld, where each may play another game. */
const isMultiworld = title => saysNow(sentenceOf(String(title || '')), [...MULTIWORLD_TERMS, ARCHIPELAGO_SHORT]);

/** The channels a title names ("… with @abc"). */
const channelsNamed = title => [...String(title || '').matchAll(/@(\w{3,25})/g)].map(mention => mention[1].toLowerCase());

module.exports = {
  acronymsOf, categoryRules, catchAllRules, anywhereRules, acronymPatterns, isRandomizerStream, isRerun, isOriginalGame, isMultiworld, channelsNamed
};
