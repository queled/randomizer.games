const test = require('node:test');
const assert = require('node:assert/strict');
const { findNewGames, classifyNewGames, leavingUpdate, newGameDoc, collectRandoListGames, fullTitle, isApworldOfficialSite, findMissingLinks } = require('../scripts/sync-rando-list');

const rando = (games, extra = {}) => ({ games, identifier: 'someone', url: `https://example.org/${games[0]}`, name: null, obsolete: false, ...extra });
const series = (games, randomizers) => ({
  seriesFile: 'Series.yml',
  seriesName: 'Series',
  games: games.map(name => ({ name })),
  randomizers
});
const game = (id, name, extra = {}) => ({ id, name, ...extra });

test('findNewGames skips games the site knows by any of their names', () => {
  const data = [series(
    ['Star Ranger', 'Star Ranger II: Echoes', 'Moon Diver', 'Old Quest', 'Sky Patrol'],
    [
      rando(['Star Ranger']),
      rando(['Star Ranger II: Echoes']),
      rando(['Moon Diver']),
      rando(['Old Quest'], { obsolete: true }),
      rando(['Sky Patrol'])
    ]
  )];
  const games = [
    game('sr', 'Star Ranger'),
    game('sr2', 'Star Ranger 2', { official: { name: 'Star Ranger II: Echoes' } }),
    game('sp', 'Sky Patrol HD', { integrations: { randoList: { gameNames: ['Sky Patrol'] } } })
  ];
  // Only active randomizers make a new game
  assert.deepEqual(findNewGames(data, games).map(g => g.name), ['Moon Diver']);
});

test('collectRandoListGames gathers the randomizers of a game listed in several series', () => {
  const data = [
    series(['Moon Diver'], [rando(['Moon Diver'], { url: 'https://a.example' })]),
    series(['Moon Diver'], [rando(['Moon Diver'], { url: 'https://b.example' })])
  ];
  const all = collectRandoListGames(data);
  assert.equal(all.size, 1);
  assert.deepEqual([...all.values()][0].randomizers.map(r => r.url), ['https://a.example', 'https://b.example']);
});

test('classifyNewGames creates a game nothing resembles', () => {
  const entry = { name: 'Moon Diver', randomizers: [rando(['Moon Diver'])] };
  const { create, review } = classifyNewGames([entry], [game('sr', 'Star Ranger')]);
  assert.deepEqual(review, []);
  assert.deepEqual(create.map(c => c.name), ['Moon Diver']);
});

test('classifyNewGames sends a name only a looser form ties to a game to review', () => {
  const games = [game('sr', 'Star Ranger'), game('sr2', 'Star Ranger 2')];
  const entries = [
    { name: 'Star Ranger: Frozen Core', randomizers: [] }, // main title
    { name: 'Star Ranger 2 (2024)', randomizers: [] },     // without brackets
    { name: 'The Star Ranger', randomizers: [] }           // other spelling
  ];
  const { create, review } = classifyNewGames(entries, games);
  assert.deepEqual(create, []);
  assert.deepEqual(review.map(r => [r.entry.name, r.candidates]), [
    ['Star Ranger: Frozen Core', ['sr']],
    ['Star Ranger 2 (2024)', ['sr2']],
    ['The Star Ranger', ['sr']]
  ]);
});

test('leavingUpdate drops the rando-list links of a game that left and dates it once', () => {
  const now = new Date('2026-12-19');
  const left = {
    resources: {
      sites: [{ url: 'https://rl.example', source: 'rando-list' }, { url: 'https://own.example', source: 'manual' }],
      officialSite: { url: 'https://rl.example' }
    },
    integrations: { randoList: { enabled: true } }
  };
  assert.deepEqual(leavingUpdate(left, now), {
    'resources.sites': [{ url: 'https://own.example', source: 'manual' }],
    'integrations.randoList.enabled': false,
    'integrations.randoList.leftAt': now,
    'resources.officialSite': null
  });

  const earlier = new Date('2026-12-01');
  assert.equal(leavingUpdate({ resources: { sites: [] }, integrations: { randoList: { enabled: false, leftAt: earlier } } }, now), null);
  // An official site chosen by hand stays
  const own = leavingUpdate({
    resources: { sites: [{ url: 'https://rl.example', source: 'rando-list' }], officialSite: { url: 'https://own.example' } },
    integrations: { randoList: { enabled: true, leftAt: earlier } }
  }, now);
  assert.equal(own['integrations.randoList.leftAt'], earlier);
  assert.equal('resources.officialSite' in own, false);
});

test('newGameDoc ties the new game to all its rando-list names', () => {
  const now = new Date('2026-12-19');
  const doc = newGameDoc('mdc', 'Moon Diver Collection', [
    { name: 'Moon Diver', seriesFile: 'Moon_Diver.yml' },
    { name: 'Moon Diver II', seriesFile: 'Moon_Diver.yml' }
  ], now);
  assert.equal(doc.source.origin, 'rando-list');
  assert.deepEqual(doc.integrations.randoList, {
    enabled: true, seriesFile: 'Moon_Diver.yml', gameName: 'Moon Diver', gameNames: ['Moon Diver II'], confidence: 'auto', lastSync: now
  });
  assert.equal(doc.randomizer.shortName, 'MDC Randomizer');
  assert.equal(doc.randomizer.tinyName, 'MDCR');
});

test('fullTitle ties a numbered game named without its subtitle to its full title', () => {
  const twitch = categoryName => ({ integrations: { twitch: { categoryName } } });
  const sr9 = game('sr9', 'Star Ranger IX', twitch('Star Ranger IX: Echoes of Light'));
  assert.equal(fullTitle(sr9), 'Star Ranger IX: Echoes of Light');
  assert.deepEqual(findNewGames([series(['Star Ranger IX: Echoes of Light'], [rando(['Star Ranger IX: Echoes of Light'])])], [sr9]), []);
  // No number, or the category of another game: no guess
  assert.equal(fullTitle(game('sr', 'Star Ranger', twitch('Star Ranger: Echoes'))), null);
  assert.equal(fullTitle(game('sr3', 'Star Ranger 3', twitch('Star Ranger 2: Echoes'))), null);
  assert.equal(fullTitle(game('sr2', 'Star Ranger 2')), null);
});

test('isApworldOfficialSite: only an official site that comes from the APWorld list', () => {
  const sites = [{ url: 'https://ap.example', source: 'apworld' }, { url: 'https://core.example', source: 'archipelago' }];
  assert.equal(isApworldOfficialSite({ sites, officialSite: { url: 'https://ap.example' } }), true);
  assert.equal(isApworldOfficialSite({ sites, officialSite: { url: 'https://core.example' } }), false);
  assert.equal(isApworldOfficialSite({ sites, officialSite: { url: 'https://own.example' } }), false);
  assert.equal(isApworldOfficialSite({ sites }), false);
});

test('findMissingLinks lists the active links no game of that name has', () => {
  const data = [series(['Star Ranger', 'Moon Diver', 'Sky Patrol'], [
    rando(['Star Ranger'], { url: 'https://a.example' }),
    rando(['Star Ranger'], { url: 'https://b.example' }),
    rando(['Star Ranger'], { url: 'https://old.example', obsolete: true }),
    rando(['Star Ranger'], { url: 'https://archipelago.gg/' }),
    rando(['Moon Diver'], { url: 'https://c.example' }),
    rando(['Sky Patrol'], { url: 'https://d.example' })
  ])];
  const games = [game('sr', 'Star Ranger', { resources: { sites: [
    { url: 'https://a.example' }, { url: 'https://archipelago.gg/games/Star%20Ranger/info/en', isArchipelago: true }
  ] } })];
  assert.deepEqual(findMissingLinks(data, games, new Set(['Sky Patrol'])), [
    { name: 'Star Ranger', candidates: ['sr'], urls: ['https://b.example'] },
    { name: 'Moon Diver', candidates: [], urls: ['https://c.example'] }
  ]);
});
