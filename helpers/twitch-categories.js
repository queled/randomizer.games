/**
 * The Twitch categories each game is streamed under, and the game of a stream whose category
 * several games share.
 */

const { acronymsOf, categoryRules, catchAllRules, anywhereRules, acronymPatterns } = require('./stream-detection');

// Categories of a game besides the one of its sheet, by id: Twitch answers some names with a
// duplicate category (a remake, another version, a stub)
const MORE_CATEGORY_IDS = {
  // Combos of two games or more: streamed under the games they join
  ootmm: ['11557', '12482'],
  smz3: ['9435', '7595'],
  hodbt: ['16541', '8352'],
  mpcg: ['14198', '1459'],
  z1m1: ['10979', '19813'],
  z1m1z3m3: ['10979', '19813', '9435', '7595'],
  // Games without a category: streamed under those they remake or gather
  mmtww: ['4815', '12870', '4133', '1478044090', '1003948618', '1311228706'],
  dq12: ['18994872', '327576750'],
  hlt: ['2755', '15141', '7157'],
  // Every main game of a series
  upkmn: [
    '1982936547',
    '3623', '1528763908', '17124',
    '7528', '185837347', '14543',
    '9287', '1144464298', '10609', '13332',
    '2993', '1343302596', '19745', '23857',
    '27602', '1432908059', '33734', '1690221315',
    '103828', '2045592890', '460327',
    '491599', '1926347727', '497334', '351385416'
  ],
  // Games sold as two versions, listed together, apart, or both
  fe14: ['405007883', '1674286069'],
  dwm2: ['395287996', '1982003207', '74065666'],
  mmbn3: ['1550736308', '1388250717'],
  mmbn5: ['1984284718', '324568485', '831068607', '1296951556'],
  mmbn6: ['1565051033', '740052011', '1809826844', '1247663652'],
  ie2: ['23396', '711834465'],
  iegcs: ['259153033', '1080451162'],
  medabots: ['20912', '1355062682'],
  dwdd: ['1786018241', '22093'],
  pkmnrb: ['3623', '1528763908'],
  pkmnbw: ['27602', '1432908059'],
  pkmnbw2: ['33734', '1690221315'],
  // A game and its ports, remasters or other editions
  bg2: ['9769', '1116745944'],
  botw: ['614192120'],
  br: ['975920470'],
  cc: ['1192093612'],
  ct: ['1102899018'],
  dkcr: ['478131056'],
  doom: ['1432406535'],
  dos2de: ['867276577'],
  ds2sotfs: ['91423'],
  dw: ['1565834559', '1775376845'],
  dw2: ['604531278', '451728013', '835849790'],
  dw3: ['1385699518', '1253712846'],
  dw4: ['488153', '1734826487'],
  eo: ['1658007034'],
  ff: ['26677558'],
  ff4: ['422844163', '828592541'],
  ff5: ['1692274562'],
  ff6: ['5815'],
  ff7: ['681958703'],
  ff8: ['11282', '1736914392'],
  ff9: ['1088307608'],
  gta3: ['3412', '1600310041'],
  gtasa: ['89250567'],
  h3tmcc: ['9178'],
  hmpdmm: ['166649486'],
  kh2fm: ['4375', '494099'],
  khddd: ['1515498873'],
  khfm: ['10081', '494099'],
  ladx: ['3337'],
  legorrmm: ['9147', '375440842'],
  lom: ['14582'],
  me: ['19348'],
  oatbfdd: ['2058307543'],
  ohd: ['467024621'],
  pd: ['2686', '1650657345'],
  pvz: ['1143024882', '1076293803'],
  rayman2: ['870321370', '569'],
  re: ['932115604'],
  re2: ['1188964312'],
  re3m: ['1530232334'],
  re4: ['1735523241'],
  rer: ['418892281', '492035'],
  s12hd: ['1389129627'],
  s2bot: ['14286'],
  s3hat: ['14980'],
  sa2: ['6263'],
  sh3: ['1459558487'],
  smt3n: ['673382043'],
  sth2006: ['1808330168'],
  tes5s: ['1050003477', '1258270417'],
  totk: ['1981388235'],
  xc2: ['2105229629'],
  xc3: ['1727171459'],
  xcx: ['1885725941'],
  // Categories Twitch does not find by the name of the sheet
  ckiotv: ['1283718168'],
  dbotb: ['511838'],
  mttne: ['353083043'],
  raccoin: ['181478555'],
  sotm: ['490758'],
  tlosdotd: ['19089'],
  xcom2wotc: ['489767']
};

// Games where a "randomizer" draws a team, a loadout or a map
const DRAWS = /football manager|ea sports fc|fifa|efootball|nba 2k|nhl \d|madden|mlb the show|wwe 2k|\bf1 \d|rocket league|call of duty|dead by daylight|fortnite|overwatch|valorant|counter-strike|apex legends|rainbow six|battlefield|marvel rivals/i;

// A hack named with an everyday word counts only when the title ties it to the randomizer
// ("<name> rando…") or to the base game ("<base> <name>", "<base>: <name>")
const hackNames = (bases, ...names) => names.flatMap(name => [
  `${name} rando`,
  ...bases.flatMap(base => [`${base} ${name}`, `${base}: ${name}`, `${base} - ${name}`])
]);
const SM = ['super metroid', 'sm'];
const MZM = ['metroid zero mission', 'metroid: zero mission', 'zero mission', 'mzm', 'zm'];

// The games that share the category of another one (combos, hacks, mods, versions) and the
// names, at the start of a word of the title, that tell them from it. First one named wins
const NAMES_IN_TITLES = {
  // Combos
  ootmm: /(?<![a-z0-9])(?:oot|ocarina(?: of time)?) ?(?:[x+/&]|and)? ?(?:mm|majora)/i,
  smz3: /(?<![a-z0-9])(?:sm ?[x+]? ?z3|z3 ?[x+]? ?sm(?![a-z])|shindig|metroid alttp|super metroid\W*(?:(?:x|and) )?(?:a )?link|link to the past\W*(?:(?:x|and) )?super metroid)/i,
  hodbt: ['hodbt', 'hod bt', 'hodxbt', 'harmony bomberman'],
  mpcg: ['mpcg', 'crossgame', 'cross game', 'mp1 mp2', 'prime crossover'],
  z1m1z3m3: ['z1m1z3m3', 'z1m1z3', 'quad rando', 'quad crossover rando'],
  z1m1: ['z1m1', 'z1 m1', 'zelda metroid nes', 'z1xm1'],
  mmtww: ['wily wars', 'wilywars', 'wily war', 'mmtww', 'mega world', 'megaworld'],
  // The randomizer of a whole series, and the challenges played with it
  upkmn: [
    'upr', 'universal pokemon', 'universal pokémon', 'universal randomizer', 'ironmon', 'iron mon', 'roguemon', 'rogue mon', 'gemerald', 'kaizo', 'wonka'
  ],
  // Another game on the same cartridge or disc, another edition
  alttpfs: ['four swords', 'alttpfs', 'gba'],
  aomee: ['extended edition'],
  bgt: ['trilogy', 'bgt'],
  'ff1&2dos': ['dawn of souls'],
  hlt: ['trilogy'],
  hreatmcc: ['halo reach', 'halo: reach'],
  khfm: /(?<![a-z0-9])(?:kh ?(?:1(?!\.5)|fm)|kingdom hearts (?:1(?!\.5)|fm|final mix))/i,
  l2ac: ['ancient cave', 'l2ac'],
  openmw: ['openmw', 'open mw'],
  ootmq: ['master quest', 'mq', 'ootmq'],
  pvsznet: ['plantsvszombies.net'],
  skc: ['knuckles collection', 's&k collection'],
  sth2006: ['sonic 06', 'sonic 2006', 'sonic the hedgehog 2006', 'sonic the hedgehog (2006)', 'sth06'],
  // Hacks: a distinctive name is enough, an everyday word is not
  bnw: ['brave new world', 'bnw'],
  mzmdf: hackNames(MZM, 'deep freeze'),
  mzmsm: ['spooky mission rando', 'spooky mission 1'],
  mzmsm2: ['spooky mission 2', 'spooky mission ii'],
  mzmss: ['scrolls six', 'scrolls 6'],
  mzmwm: ['winter mission'],
  ootbijmqwt: ['water temple'],
  pkmncrystaldust: ['crystaldust', 'crystal dust'],
  pkmng: ['gaia'],
  r3wmm3: ['winternight'],
  sm64sm64: ['spicy mycena'],
  smascent: hackNames(SM, 'ascent'),
  smcr: ['cliffhanger redux', ...hackNames(SM, 'cliffhanger')],
  smcryogenesis: hackNames(SM, 'cryogenesis'),
  smcursed: hackNames(SM, 'cursed'),
  smdc: ['digital cube'],
  smeris: hackNames(SM, 'eris'),
  smescape2: hackNames(SM, 'escape ii', 'escape 2'),
  smgd: ['golden dawn'],
  smhm: ['hyper metroid'],
  smlw: hackNames(SM, 'lost world'),
  smmmr: ['mission rescue'],
  smnature: hackNames(SM, 'nature'),
  smod: hackNames(SM, 'open doors'),
  smoxide: hackNames(SM, 'oxide'),
  smpb: ['project base'],
  smrecovery: hackNames(SM, 'recovery'),
  smredesign: hackNames(SM, 'redesign'),
  smroj: ['return of justin'],
  smsa2: ['sunshine arcade'],
  smsj: ['junkoid'],
  smstardust: hackNames(SM, 'stardust'),
  smsubversion: hackNames(SM, 'subversion'),
  smszm: ['super zero mission'],
  smtbp: ['blue plague'],
  smverticality: hackNames(SM, 'verticality'),
  smvitality: hackNames(SM, 'vitality', 'v i t a l i t y'),
  smwsmw: ['spicy mycena'],
  smzf: ['z-factor', 'z factor', 'zfactor'],
  zagdx: ['gdx'],
  // Mods, modpacks and maps
  bg3tot: ['trials of tav'],
  ccmo: ['mental omega'],
  ccr: ['reloaded'],
  dapotheosis: ['drehmal'],
  fp: ['platformer'],
  maem: ['aem'],
  mgsmgs: ['masala'],
  mvh: ['vault hunters'],
  payday2cd: ['criminal dawn'],
  secmod: ['secmod'],
  wynncraft: ['wynncraft'],
  // A game made for Archipelago, streamed under its category
  jigsaw: ['jigsaw']
};
const NAME_PATTERNS = new Map(Object.entries(NAMES_IN_TITLES).map(([id, names]) => [
  id,
  names instanceof RegExp
    ? names
    : new RegExp(`(?<![a-z0-9])(?:${names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'i')
]));

// Those that tell the game in any category, as the acronyms of randomizers do
const CLEAR_NAMES = new Map([['ootmm', NAMES_IN_TITLES.ootmm], ['upkmn', /(?<![a-z])(?:iron|rogue) ?mon/i]]);

// Categories that are not those of a game of the site. `all`: nothing else is streamed there;
// `anyGame`: of any game
const OTHER_CATEGORIES = {
  1062834287: { all: true }, // Archipelago
  27284: { anyGame: true }, // Retro
  // Twitch gives this remake the name of the original (`name`: the one to show instead), whose
  // streamers pick it by mistake. `names`: what tells them in a title, null for the remake;
  // `except`: an acronym of theirs that means the remake there
  2067181260: {
    name: 'Ocarina of Time (remake)',
    names: new Map([[null, /remake/i], ['ootmm', NAMES_IN_TITLES.ootmm], ['oot', /(?<![a-z])(?:soh|n64|zootr)(?![a-z])|harkinian/i]]),
    except: ['ootr']
  }
};

// racetime.gg categories a game has for its randomizer alone
const randomizerSlugs = game => {
  const { gameSlug, gameSlugs, goalFilters } = game.integrations?.racetime || {};
  return [...new Set([gameSlug, ...(gameSlugs || [])])].filter(slug => slug && !goalFilters?.[slug]);
};

/** The name Twitch may list a game under. */
const twitchNameOf = sheet => sheet.integrations?.twitch?.categoryName || sheet.official?.name || sheet.name;
const isListed = sheet => Boolean(sheet.integrations?.twitch?.categoryId || MORE_CATEGORY_IDS[sheet.id]);

/** The names to look up on Twitch, for the sheets whose category is not known. */
const namesToFind = sheets => sheets.filter(sheet => !isListed(sheet)).map(twitchNameOf).filter(Boolean);

const asGame = sheet => ({ id: sheet.id, slugs: randomizerSlugs(sheet) });
const simplify = name => String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** Map of game id → what names it in a title, whatever the category. */
const namesAnywhere = games => new Map([...acronymPatterns(games), ...[...CLEAR_NAMES].filter(([id]) => games.some(game => game.id === id))]);
/** Map of sheet id by name, as written in a title. */
const idsByName = sheets => new Map(sheets.flatMap(sheet => [sheet.official?.name, sheet.name].filter(Boolean).map(name => [simplify(name), sheet.id])));

/**
 * The Twitch categories to read: [{ id, games, gameIds, rules, names, all, anyGame, name }],
 * with the games listed under each, the ids of those that may be streamed there, what tells
 * their randomizers (helpers/stream-detection.js) and what names one of them in a title.
 * `idByName`: category ids of the names of namesToFind.
 */
function categoriesOfGames(sheets, idByName = new Map()) {
  const games = sheets.map(asGame);
  const acronyms = acronymsOf(games);
  const gamesOf = new Map(Object.keys(OTHER_CATEGORIES).map(id => [id, []]));
  sheets.forEach((sheet, i) => {
    const own = isListed(sheet) ? sheet.integrations?.twitch?.categoryId : idByName.get(twitchNameOf(sheet));
    for (const id of new Set([own, ...(MORE_CATEGORY_IDS[sheet.id] || [])].filter(Boolean).map(String))) {
      gamesOf.set(id, [...(gamesOf.get(id) || []), games[i]]);
    }
  });
  return [...gamesOf].map(([id, inCategory]) => {
    const other = OTHER_CATEGORIES[id];
    const ids = new Set(inCategory.map(game => game.id));
    return {
      id,
      games: inCategory,
      gameIds: [...ids, ...(other?.names?.keys() || [])].filter(Boolean),
      rules: other ? catchAllRules(games, other.except) : categoryRules(inCategory, acronyms),
      names: new Map([...NAME_PATTERNS].filter(([gameId]) => ids.has(gameId))),
      ...other,
      ...(other?.anyGame && { names: namesAnywhere(games), sheetNames: idsByName(sheets) })
    };
  });
}

/** Every other category, as one of those of categoriesOfGames. */
function remainingCategories(sheets) {
  const games = sheets.map(asGame);
  return { games: [], rules: anywhereRules(games), names: namesAnywhere(games), sheetNames: idsByName(sheets) };
}

/**
 * The game (its id) of a randomizer stream, among those of its category: the one the title
 * names, else the game the others derive from. null when the category does not tell.
 */
function gameOfStream(title, category) {
  const text = String(title || '');
  const [named] = [...category.names].find(([, pattern]) => text.search(pattern) >= 0) || [];
  if (named) return named;
  if (category.sheetNames) return gameBeforeRandomizer(text, category.sheetNames);
  const plain = category.games.find(game => !NAME_PATTERNS.has(game.id));
  return (plain || (!OTHER_CATEGORIES[category.id] && category.games[0]) || { id: null }).id;
}

/** "… <name of a sheet> Randomizer …" → the id of that sheet, or null. */
function gameBeforeRandomizer(title, sheetNames) {
  for (const { index } of title.matchAll(/rando/gi)) {
    const before = simplify(title.slice(0, index)).split(' ');
    for (let i = 0; i < before.length; i++) {
      const id = sheetNames.get(before.slice(i).join(' '));
      if (id) return id;
    }
  }
  return null;
}

/** Whether "randomizer" has another meaning in a category (its name). */
const drawsSomething = categoryName => DRAWS.test(categoryName || '');

module.exports = { categoriesOfGames, remainingCategories, gameOfStream, namesToFind, drawsSomething };
