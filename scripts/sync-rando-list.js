#!/usr/bin/env node
/**
 * Sync Rando-List
 *
 * 1. Clone/pull le repo rando-list et parse les fichiers YAML de séries
 * 2. Crée les jeux absents du site (au moins un randomizer non obsolète) :
 *    - un jeu est connu par ses noms (randoListNames), ou par OVERRIDES ;
 *    - un nom que seule une forme plus lâche relie à une fiche (sans
 *      parenthèses, sous-titre, titre principal) est signalé à vérifier, sans
 *      rien créer ni rattacher : on tranche dans OVERRIDES ;
 * 3. Met à jour les liens (sites) des jeux rattachés, et leur donne la série où
 *    rando-list les range s'ils n'en ont pas (« Dans la même série » sur les fiches)
 * 4. Une fiche créée depuis rando-list dont le jeu disparaît de la liste (ou
 *    n'a plus que des randomizers obsolètes) perd ses liens rando-list ; une
 *    semaine plus tard, s'il ne reste rien dessus, elle est supprimée.
 * 5. Contrôle que chaque lien actif de la liste est sur une fiche
 * 6. Stocke les données brutes dans rando_list_cache (le commit traité et ce
 *    qui reste à vérifier, affiché sur le tableau de bord de l'admin)
 *
 * Usage:
 *   node scripts/sync-rando-list.js                    # tout
 *   node scripts/sync-rando-list.js --dry-run          # affiche sans modifier
 *   node scripts/sync-rando-list.js --no-create        # liste les jeux à créer sans les créer
 *   node scripts/sync-rando-list.js --update-resources # sans toucher au cache
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const yaml = require('js-yaml');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const REPO_URL = process.env.RANDO_LIST_REPO || 'https://github.com/video-game-randomizers/rando-list.git';
const BRANCH = process.env.RANDO_LIST_BRANCH || 'main';
const TMP_DIR = process.env.RANDO_LIST_DIR || path.join(__dirname, 'tmp', 'rando-list');
const SERIES_DIR = path.join(TMP_DIR, 'src', 'series');

const connectDB = require('../config/database');
const { Game } = require('../models');
const { isDiscordUrl } = require('../helpers/official-site');
const { seriesNames, listedSeries } = require('../helpers/game-series');
const { norm, withoutBrackets, subtitle, mainTitle, gameNames, newGameId, randomizerShortNames, runEnrichment } = require('../services/game-names');
const { deleteOrphans } = require('../services/orphan-games');

const SOURCE = 'rando-list';
// More games leaving at once: rando-list is more likely broken than emptied, none leaves
const MAX_LEAVING_PER_RUN = 30;
const ARCHIPELAGO_HOME_RE = /^https?:\/\/(www\.)?archipelago\.gg\/?$/i;

// rando-list game name → game id, null for a game of its own (created) where a
// looser form of the name points to another game, false for a name left out
const OVERRIDES = {
  // Other names of a game of the site
  'Resident Evil 4 (2023)': 're4r',
  'Resident Evil 7: Biohazard': 're7',
  'Turok 2: Seeds of Evil': 'turok2',
  // Games of their own, though a looser form of their name is another game's
  'Dragon Quest Monsters: Joker 2': null,
  'Dragon Quest Monsters: Joker 2 Professional': null,
  'Ratchet & Clank: Rift Apart': null,
  'Turok: Evolution': null,
  'Uncharted Waters': null
};

// rando-list game name → name of the new game, for games of one release
const NEW_GAME_NAMES = {
  'Dragon Quest Monsters: Joker 2 Professional': 'Dragon Quest Monsters: Joker 2',
  'Suikoden I HD Remaster: Gate Rune War': 'Suikoden I & II HD Remaster',
  'Suikoden II HD Remaster: Dunan Unification War': 'Suikoden I & II HD Remaster'
};

// New game name → id, where the initials read badly
const NEW_GAME_IDS = {
  'Suikoden I & II HD Remaster': 's12hd',
  'Turok: Evolution': 'turokevo',
  'Zone of the Enders 2: The 2nd Runner Mars': 'zoe2'
};

/**
 * Clone ou met à jour le repo
 */
function syncRepo() {
  console.log('📥 Synchronisation du repo rando-list...');
  
  if (fs.existsSync(path.join(TMP_DIR, '.git'))) {
    console.log('  → git pull');
    execSync(`git -C "${TMP_DIR}" fetch origin ${BRANCH}`, { stdio: 'pipe' });
    execSync(`git -C "${TMP_DIR}" reset --hard origin/${BRANCH}`, { stdio: 'pipe' });
  } else {
    console.log('  → git clone');
    fs.mkdirSync(path.dirname(TMP_DIR), { recursive: true });
    execSync(`git clone --depth 1 --branch ${BRANCH} "${REPO_URL}" "${TMP_DIR}"`, { stdio: 'pipe' });
  }
  
  const commitHash = execSync(`git -C "${TMP_DIR}" rev-parse HEAD`, { encoding: 'utf8' }).trim();
  console.log(`  ✓ Commit: ${commitHash.slice(0, 8)}`);
  
  return commitHash;
}

/**
 * Parse tous les fichiers YAML de séries
 */
function parseSeriesFiles() {
  const seriesFiles = fs.readdirSync(SERIES_DIR)
    .filter(f => f.endsWith('.yml') || f.endsWith('.yaml'));
  
  console.log(`\n📂 ${seriesFiles.length} fichiers de séries trouvés`);
  
  const allData = [];
  
  for (const file of seriesFiles) {
    try {
      const filePath = path.join(SERIES_DIR, file);
      const content = fs.readFileSync(filePath, 'utf8');
      const data = yaml.load(content);
      
      if (!data || !data.games || !data.randomizers) {
        console.log(`  ⚠️  ${file} - structure invalide, ignoré`);
        continue;
      }
      
      // Parser les jeux
      const games = [];
      for (const [gameName, gameData] of Object.entries(data.games)) {
        games.push({
          name: gameName,
          genres: gameData.genres || [],
          platforms: gameData.platforms || [],
          releaseDate: gameData['release-date'] || null,
          releaseYear: gameData['release-date'] ? new Date(gameData['release-date']).getFullYear() : null,
          subSeries: gameData['sub-series'] || null,
          comment: gameData.comment || null
        });
      }
      
      // Parser les randomizers avec détection Archipelago
      const randomizers = data.randomizers.map(r => {
        const url = r.url || '';
        const isArchipelago = url.toLowerCase().includes('archipelago');
        
        return {
          games: r.games || [],
          identifier: r.identifier,
          url: url,
          name: r.name || null,
          multiworld: r.multiworld || null,
          opensource: r.opensource || false,
          obsolete: r.obsolete || false,
          isArchipelago: isArchipelago,
          comment: r.comment || null,
          addedDate: r['added-date'] || null,
          updatedDate: r['updated-date'] || null
        };
      });
      
      allData.push({
        seriesFile: file,
        seriesName: data.name,
        subSeries: data['sub-series'] || [],
        comment: data.comment || null,
        games,
        randomizers,
        _parsedAt: new Date()
      });
      
      console.log(`  ✓ ${file}: ${games.length} jeux, ${randomizers.length} randomizers`);
      
    } catch (error) {
      console.error(`  ❌ ${file}: ${error.message}`);
    }
  }
  
  return allData;
}

/**
 * Sauvegarde les données dans la collection cache
 */
async function saveToCacheCollection(seriesData, commitHash, toCheck) {
  const colName = 'rando_list_cache';
  const col = mongoose.connection.collection(colName);
  
  const metadata = {
    _id: '_metadata',
    lastSync: new Date(),
    commitHash,
    toCheck,
    seriesCount: seriesData.length,
    totalGames: seriesData.reduce((sum, s) => sum + s.games.length, 0),
    totalRandomizers: seriesData.reduce((sum, s) => sum + s.randomizers.length, 0)
  };
  
  const bulk = [
    { updateOne: { filter: { _id: '_metadata' }, update: { $set: metadata }, upsert: true } }
  ];
  
  for (const series of seriesData) {
    const id = series.seriesFile.replace(/\.ya?ml$/, '');
    bulk.push({
      updateOne: {
        filter: { _id: id },
        update: { $set: { ...series, _id: id } },
        upsert: true
      }
    });
  }
  
  const result = await col.bulkWrite(bulk, { ordered: false });
  console.log(`\n💾 Cache mis à jour: ${result.upsertedCount} créés, ${result.modifiedCount} modifiés`);
  
  return metadata;
}

/**
 * Construit un index des randomizers par identifiant et nom de jeu
 */
function buildRandomizerIndex(seriesData) {
  const byIdentifier = new Map();
  const byGameName = new Map();
  
  for (const series of seriesData) {
    for (const rando of series.randomizers) {
      if (rando.obsolete) continue;
      
      // Index par identifier
      if (rando.identifier) {
        byIdentifier.set(rando.identifier.toLowerCase(), {
          ...rando,
          seriesFile: series.seriesFile,
          seriesName: series.seriesName
        });
      }
      
      // Index par nom de jeu
      for (const gameName of rando.games) {
        const key = normalizeGameName(gameName);
        if (!byGameName.has(key)) {
          byGameName.set(key, []);
        }
        byGameName.get(key).push({
          ...rando,
          gameName,
          seriesFile: series.seriesFile,
          seriesName: series.seriesName
        });
      }
    }
  }
  
  return { byIdentifier, byGameName };
}

function normalizeGameName(name) {
  return name.toLowerCase()
    .replace(/^\([ivx]+(-[ivx]+)?\)\s*/, '') // generation prefix of a series file, e.g. "(III) Name"
    .replace(/[^a-z0-9]/g, '')
    .replace(/thelegendofzelda/g, 'zelda')
    .replace(/supermetroid/g, 'sm')
    .replace(/randomizer/g, '');
}

// A hack is named after the game it modifies, whose Twitch category it shares
// ("<Base game>: <Hack>"), but rando-list may list it under the hack's title alone
function hackTitle(game) {
  const base = game.integrations?.twitch?.categoryName;
  const name = game.name || '';
  if (!base || !name.toLowerCase().startsWith(base.toLowerCase())) return null;
  const match = name.slice(base.length).match(/^\s*[:–-]\s+(.+)$/);
  return match ? match[1].trim() : null;
}

// A game named without its subtitle ("Star Ranger 2"), when its Twitch category has
// the full title ("Star Ranger 2: Echoes"). Not without a number: "Star Ranger"
// and "Star Ranger: Echoes" may be two games
function fullTitle(game) {
  const category = game.integrations?.twitch?.categoryName;
  const main = mainTitle(category);
  if (!main || !/\d$/.test(norm(main)) || norm(main) !== norm(game.name)) return null;
  return category;
}

// rando-list names an override gives to a game id
const overrideNames = id => Object.keys(OVERRIDES).filter(name => OVERRIDES[name] === id);

/**
 * Names under which rando-list may list a game, for its links and to know it is
 * no new game (a short name reduced to an abbreviation, "XY Randomizer" → "xy",
 * would collide with other games)
 */
function randoListNames(game) {
  const shortName = game.randomizer?.shortName;
  return [
    game.name,
    game.official?.name,
    game.randomizer?.name,
    shortName && normalizeGameName(shortName).length > 3 ? shortName : null,
    game.integrations?.randoList?.gameName,
    ...(game.integrations?.randoList?.gameNames || []),
    hackTitle(game),
    fullTitle(game),
    ...overrideNames(game.id)
  ].filter(Boolean);
}

/**
 * Update for a game the sync created that is no longer on rando-list (or only
 * with obsolete randomizers): its rando-list links go, it gets the date it left
 * (see deleteOrphans). Null if it already left.
 */
function leavingUpdate(game, now) {
  const randoList = game.integrations?.randoList || {};
  const ownSites = (game.resources?.sites || []).filter(s => s.source === SOURCE);
  if (randoList.leftAt && !randoList.enabled && !ownSites.length) return null;
  const set = {
    'resources.sites': (game.resources?.sites || []).filter(s => s.source !== SOURCE),
    'integrations.randoList.enabled': false,
    'integrations.randoList.leftAt': randoList.leftAt || now
  };
  if (ownSites.some(s => s.url === game.resources?.officialSite?.url)) set['resources.officialSite'] = null;
  return set;
}

// The official site is a community APWorld, which its sync picks when the game has
// no other link: a randomizer of the game itself takes its place
function isApworldOfficialSite(resources) {
  const url = resources?.officialSite?.url;
  return !!url && (resources.sites || []).some(s => s.url === url && s.source === 'apworld');
}

/**
 * Met à jour les ressources des Games existants
 * NOTE: N'écrase pas les jeux dont source.origin='manual' ou les noms curés manuellement
 * (origin 'randorandy', hacks Super Metroid pris sur randorandy.github.io, restent synchronisés)
 */
async function updateGameResources(seriesData, dryRun = false, now = new Date()) {
  console.log('\n🔗 Mise à jour des ressources des jeux...');
  
  const games = await Game.find({ enabled: { $ne: false } });
  console.log(`  ${games.length} jeux en BDD`);
  
  const { byIdentifier, byGameName } = buildRandomizerIndex(seriesData);
  const knownSeries = seriesNames(games);
  
  const stats = { updated: 0, notFound: 0, multipleUrls: 0, skippedManual: 0, left: [] };
  const leaving = [];
  
  for (const game of games) {
    // === PROTECTION DES DONNÉES MANUELLES ===
    // Ne pas écraser les jeux qui ont été importés/curés manuellement
    const origin = game.source?.origin;
    if (origin === 'manual') {
      stats.skippedManual++;
      continue;
    }
    
    // Si le jeu a un randoList.confidence = 'manual', on ne modifie que les sites
    const isManuallyLinked = game.integrations?.randoList?.confidence === 'manual';
    
    // Chercher les infos rando-list pour ce jeu
    let matchedRandomizers = [];
    
    // 1. Essayer par l'identifier stocké dans integrations
    const storedIdentifier = game.integrations?.randoList?.randomizerIdentifier;
    if (storedIdentifier && byIdentifier.has(storedIdentifier.toLowerCase())) {
      matchedRandomizers.push(byIdentifier.get(storedIdentifier.toLowerCase()));
    }
    
    // 2. Chercher par nom de jeu
    // Exact rando-list names found, kept on the game so that the link survives a rename
    const matchedNames = new Set();
    for (const name of randoListNames(game)) {
      const normalized = normalizeGameName(name);
      if (byGameName.has(normalized)) {
        matchedRandomizers.push(...byGameName.get(normalized));
        byGameName.get(normalized).forEach(r => matchedNames.add(r.gameName));
      }
    }
    
    // Dédupliquer par URL : un même randomizer peut avoir un lien par version du jeu (jeux fusionnés)
    const uniqueRandomizers = [];
    const seenKeys = new Set();
    for (const r of matchedRandomizers) {
      const key = r.url || r.identifier;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        uniqueRandomizers.push(r);
      }
    }
    
    if (uniqueRandomizers.filter(r => r.url).length === 0) {
      stats.notFound++;
      // A game created from rando-list that left it
      const set = origin === SOURCE && leavingUpdate(game, now);
      if (set) leaving.push({ game, set });
      continue;
    }
    
    // Construire la liste des sites
    const sites = uniqueRandomizers
      .filter(r => r.url)
      .map(r => ({
        url: r.url,
        name: r.name || r.identifier || extractDomainName(r.url),
        source: SOURCE,
        isArchipelago: r.isArchipelago || false,
        isObsolete: r.obsolete || false
      }));
    
    // Déterminer le site officiel (jamais un lien Discord : fil d'entraide ou fichier
    // joint, dont les adresses expirent)
    let officialSite = null;
    const activeSites = sites.filter(s => !s.isObsolete && !isDiscordUrl(s.url));
    
    if (activeSites.length === 1) {
      // Un seul site = c'est le site officiel
      officialSite = {
        url: activeSites[0].url,
        name: activeSites[0].isArchipelago ? 'Archipelago' : activeSites[0].name,
        isArchipelago: activeSites[0].isArchipelago
      };
    } else if (activeSites.length > 1) {
      stats.multipleUrls++;
      // Plusieurs sites: ne pas définir automatiquement le site officiel
      // (sera géré manuellement)
    }
    
    // Préparer la mise à jour
    // Pour les jeux manuellement liés, on ne met à jour QUE les sites (pas les infos randomizer)
    const updates = {};
    const unset = {};
    
    // Toujours mettre à jour les sites (fusion avec les existants pour éviter d'écraser
    // les sites manuels et ceux d'Archipelago / Multiworld)
    const existingManualSites = (game.resources?.sites || [])
      .filter(s => s.source !== SOURCE);
    const allSites = [...sites];
    // Ajouter les sites manuels qui n'existent pas déjà
    for (const manualSite of existingManualSites) {
      if (!allSites.find(s => s.url === manualSite.url)) {
        allSites.push(manualSite);
      }
    }
    updates['resources.sites'] = allSites;
    
    // Ne mettre à jour le site officiel que s'il n'est pas déjà défini manuellement
    // (un APWorld communautaire, pris faute de mieux, laisse la place)
    if (officialSite && (!game.resources?.officialSite?.url ||
        (!officialSite.isArchipelago && isApworldOfficialSite(game.resources)))) {
      if (game.resources?.officialSite?.url) console.log(`  🏠 ${game.id} : site officiel ${game.resources.officialSite.url} → ${officialSite.url}`);
      updates['resources.officialSite'] = officialSite;
    }
    
    // La série d'un jeu qui n'en a jamais eu (vidée dans l'admin, elle est à null et le reste)
    const series = game.series === undefined && uniqueRandomizers.map(r => listedSeries(r.seriesName, knownSeries)).find(Boolean);
    if (series) updates.series = series;
    
    // Mettre à jour les infos randomizer SEULEMENT si pas de liaison manuelle
    if (!isManuallyLinked) {
      const primaryRando = uniqueRandomizers[0];
      if (primaryRando) {
        if (primaryRando.opensource !== undefined) {
          updates['randomizer.opensource'] = primaryRando.opensource;
        }
        if (primaryRando.addedDate) {
          updates['randomizer.addedDate'] = new Date(primaryRando.addedDate);
        }
        if (primaryRando.updatedDate) {
          updates['randomizer.updatedDate'] = new Date(primaryRando.updatedDate);
        }
      }
    }
    
    // A game created from rando-list back on it (or still there)
    if (origin === SOURCE) {
      if (!game.integrations?.randoList?.enabled) updates['integrations.randoList.enabled'] = true;
      if (game.integrations?.randoList?.leftAt) unset['integrations.randoList.leftAt'] = '';
    }
    
    if (dryRun) {
      console.log(`  📋 [DRY-RUN] ${game.id}: ${allSites.length} site(s)${isManuallyLinked ? ' (liaison manuelle)' : ''}${series ? `, série « ${series} »` : ''}`);
    } else {
      const namesUpdate = randoListNamesUpdate(game, matchedNames);
      Object.assign(updates, namesUpdate.$set);
      await Game.updateOne({ id: game.id }, {
        $set: updates,
        ...(Object.keys(unset).length && { $unset: unset }),
        ...(namesUpdate.$addToSet && { $addToSet: namesUpdate.$addToSet })
      });
      stats.updated++;
    }
  }
  
  if (leaving.length > MAX_LEAVING_PER_RUN) {
    console.log(`\n⚠️ ${leaving.length} fiches créées depuis rando-list n’y sont plus (${leaving.map(l => l.game.id).join(', ')}) : ` +
      `plus de ${MAX_LEAVING_PER_RUN} d’un coup, aucune n’est touchée, à vérifier`);
  } else if (leaving.length) {
    console.log('\n📤 Fiches créées depuis rando-list qui n’y sont plus (liens rando-list retirés) :');
    for (const { game, set } of leaving) {
      console.log(`  - ${game.id} — ${game.name}`);
      if (!dryRun) await Game.updateOne({ id: game.id }, { $set: set });
      stats.left.push(game.id);
    }
  }
  
  console.log(`\n  ✓ ${stats.updated} mis à jour, ${stats.skippedManual} jeux manuels ignorés, ${stats.notFound} non trouvés, ${stats.multipleUrls} avec plusieurs URLs`);
  return stats;
}

/**
 * Update that records the rando-list names matched for a game: the first one becomes
 * integrations.randoList.gameName if the game has none, the others go to gameNames.
 */
function randoListNamesUpdate(game, matchedNames) {
  const current = game.integrations?.randoList || {};
  const known = new Set([current.gameName, ...(current.gameNames || [])].filter(Boolean));
  const missing = [...matchedNames].filter(name => !known.has(name));
  if (missing.length === 0) return {};

  const update = {};
  if (!current.gameName) {
    update.$set = { 'integrations.randoList.gameName': missing.shift() };
  }
  if (missing.length > 0) {
    update.$addToSet = { 'integrations.randoList.gameNames': { $each: missing } };
  }
  return update;
}

function extractDomainName(url) {
  try {
    const hostname = new URL(url).hostname;
    return hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/**
 * Games of rando-list, by normalized name: { name, series, seriesFile, randomizers }
 * (a game listed in several series gathers their randomizers)
 */
function collectRandoListGames(seriesData) {
  const all = new Map();
  for (const series of seriesData) {
    for (const gameData of series.games) {
      const key = normalizeGameName(gameData.name);
      const entry = all.get(key) || { name: gameData.name, series: series.seriesName, seriesFile: series.seriesFile, randomizers: [] };
      for (const r of series.randomizers) {
        if (!r.games.some(g => normalizeGameName(g) === key)) continue;
        if (!entry.randomizers.some(er => er.identifier === r.identifier && er.url === r.url)) entry.randomizers.push(r);
      }
      all.set(key, entry);
    }
  }
  return all;
}

/**
 * rando-list games no game of the site goes by, with at least one active randomizer
 */
function findNewGames(seriesData, games) {
  const known = new Set();
  for (const game of games) {
    known.add(normalizeGameName(game.id));
    for (const name of randoListNames(game)) known.add(normalizeGameName(name));
  }
  const newGames = [];
  for (const [key, entry] of collectRandoListGames(seriesData)) {
    if (known.has(key)) continue;
    if (!entry.randomizers.some(r => !r.obsolete)) continue;
    newGames.push(entry);
  }
  return newGames;
}

/**
 * What to do with the new games: { create: [{ name, entries }], review: [{ entry, candidates }],
 * skipped: [entry] }. A name only a looser form of it ties to a game (without
 * brackets, subtitle, main title, other spelling) goes to review: no guess.
 */
function classifyNewGames(newGames, games) {
  const strong = new Map();
  const weak = new Map();
  const add = (map, key, game) => key && map.set(key, new Set([...(map.get(key) || []), game.id]));
  const existingIds = new Set(games.map(g => g.id));
  for (const game of games) {
    for (const name of new Set([...gameNames(game), ...randoListNames(game)])) {
      add(strong, norm(name), game);
      for (const loose of [subtitle(name), mainTitle(name), withoutBrackets(name)]) {
        if (loose && norm(loose) !== norm(name)) add(weak, norm(loose), game);
      }
    }
    add(weak, norm(game.id), game);
  }

  const result = { create: [], review: [], skipped: [] };
  const byName = new Map();
  for (const entry of newGames) {
    const override = OVERRIDES[entry.name];
    if (override === false || (override && !existingIds.has(override))) {
      result.skipped.push(entry);
      continue;
    }
    if (override !== null) {
      const candidates = new Set();
      for (const form of [entry.name, withoutBrackets(entry.name), subtitle(entry.name), mainTitle(entry.name)]) {
        if (!form) continue;
        for (const index of [strong, weak]) {
          for (const id of index.get(norm(form)) || []) candidates.add(id);
        }
      }
      if (candidates.size) {
        result.review.push({ entry, candidates: [...candidates] });
        continue;
      }
    }
    const name = NEW_GAME_NAMES[entry.name] || entry.name;
    const group = byName.get(name) || { name, entries: [] };
    group.entries.push(entry);
    byName.set(name, group);
  }
  result.create = [...byName.values()];
  return result;
}

/**
 * Active randomizers of rando-list whose link is on none of the games that go by
 * their game's name: [{ name, candidates, urls }]. Names under review are left out,
 * as is the archipelago.gg home page for a game with a page of its own there.
 */
function findMissingLinks(seriesData, games, reviewed = new Set()) {
  const byName = new Map();
  for (const game of games) {
    for (const key of new Set(randoListNames(game).map(normalizeGameName))) {
      byName.set(key, [...(byName.get(key) || []), game]);
    }
  }
  const missing = [];
  for (const [key, entry] of collectRandoListGames(seriesData)) {
    if (reviewed.has(entry.name) || OVERRIDES[entry.name] === false) continue;
    const tied = byName.get(key) || [];
    const known = tied.flatMap(g => [g.resources?.officialSite, ...(g.resources?.sites || [])]).filter(s => s?.url);
    const urls = entry.randomizers
      .filter(r => !r.obsolete && r.url && !known.some(s => s.url === r.url))
      .filter(r => !(ARCHIPELAGO_HOME_RE.test(r.url) && known.some(s => s.isArchipelago)))
      .map(r => r.url);
    if (urls.length) missing.push({ name: entry.name, candidates: tied.map(g => g.id), urls });
  }
  return missing;
}

function newGameDoc(id, name, entries, now) {
  return {
    id,
    name,
    official: { name },
    randomizer: {
      displayName: `${name} Randomizer`,
      ...randomizerShortNames(name, id),
      name: `${name} Randomizer`,
      opensource: null
    },
    resources: { sites: [], trackers: [], guides: [], other: [] },
    integrations: {
      // The schema's default confidence ("manual") would keep enrich-twitch.js away
      twitch: { confidence: 'auto' },
      randoList: {
        enabled: true,
        seriesFile: entries[0].seriesFile,
        gameName: entries[0].name,
        gameNames: entries.slice(1).map(e => e.name),
        confidence: 'auto',
        lastSync: now
      }
    },
    source: { origin: SOURCE, importedAt: now },
    enabled: true,
    categories: []
  };
}

/**
 * New games of rando-list: created (their links come next, from updateGameResources),
 * names to check listed. Returns { created: ids, review }.
 */
async function createNewGames(seriesData, options, now) {
  console.log('\n🆕 Nouveaux jeux...');
  const games = await Game.find({}).select('id name official randomizer integrations').lean();
  const { create, review, skipped } = classifyNewGames(findNewGames(seriesData, games), games);

  for (const { entry, candidates } of review) {
    console.log(`  🔎 « ${entry.name} » : nom approchant de ${candidates.join(', ')}, à vérifier (OVERRIDES)`);
  }
  for (const entry of skipped) console.log(`  ⏭️ « ${entry.name} » écarté (OVERRIDES)`);
  if (!create.length) {
    console.log('  ✓ Aucun jeu à créer');
    return { created: [], review };
  }

  console.log(`  ${options.create && !options.dryRun ? 'Jeux créés' : 'Jeux à créer (non écrits)'} :`);
  const takenIds = new Set(games.map(g => g.id));
  const created = [];
  for (const { name, entries } of create) {
    const id = NEW_GAME_IDS[name] && !takenIds.has(NEW_GAME_IDS[name]) ? NEW_GAME_IDS[name] : newGameId(name, takenIds);
    takenIds.add(id);
    const doc = newGameDoc(id, name, entries, now);
    const labels = entries.map(e => `« ${e.name} » [${e.randomizers.filter(r => !r.obsolete).map(r => r.name || r.identifier).join(', ')}]`).join(' + ');
    console.log(`  + ${id} — ${name} (${doc.randomizer.shortName}) ${labels}`);
    if (!options.create || options.dryRun) continue;
    await Game.create(doc);
    created.push(id);
  }
  return { created, review };
}

function parseArgs(args) {
  return {
    dryRun: args.includes('--dry-run'),
    create: !args.includes('--no-create'),
    enrich: !args.includes('--no-enrich'),
    updateResourcesOnly: args.includes('--update-resources')
  };
}

async function main() {
  const args = process.argv.slice(2);
  
  if (args.includes('--help')) {
    console.log(`
Usage: node sync-rando-list.js [options]

Options:
  --dry-run          Mode simulation
  --no-create        Lister les jeux à créer sans les créer
  --no-enrich        Ne pas chercher catégorie Twitch, année et jaquette des jeux créés
  --update-resources Ne pas mettre à jour le cache rando_list_cache
  --help             Affiche cette aide

Un nom rando-list que seule une forme approchante relie à une fiche est signalé
à vérifier : on tranche dans OVERRIDES (id du jeu, null = jeu à part, false = écarté).
`);
    process.exit(0);
  }
  
  const options = parseArgs(args);
  const now = new Date();
  
  console.log('🔄 Sync Rando-List\n');
  if (options.dryRun) console.log('ℹ️ Simulation (--dry-run) : rien n’est écrit');
  
  let created = [];
  try {
    // 1. Sync repo
    const commitHash = syncRepo();
    
    // 2. Parser les fichiers
    const seriesData = parseSeriesFiles();
    
    if (seriesData.length === 0) {
      console.log('\n⚠️  Aucune donnée parsée');
      process.exit(1);
    }
    
    // 3. Connexion MongoDB
    await connectDB();
    
    // 4. Créer les nouveaux jeux
    const newGames = await createNewGames(seriesData, options, now);
    created = newGames.created;
    
    // 5. Mettre à jour les ressources des jeux (dont ceux créés à l'instant)
    await updateGameResources(seriesData, options.dryRun, now);
    
    // 6. Fiches créées depuis rando-list qui l'ont quittée depuis une semaine
    await deleteOrphans({ origin: SOURCE, integration: 'randoList', listLabel: 'de rando-list', now, dryRun: options.dryRun });
    
    // 7. Ce qui reste à vérifier : noms approchants et liens sans fiche
    const review = newGames.review.map(({ entry, candidates }) => ({
      name: entry.name, candidates, urls: entry.randomizers.filter(r => !r.obsolete && r.url).map(r => r.url)
    }));
    const games = await Game.find({ enabled: { $ne: false } }).select('id name official randomizer integrations resources').lean();
    const missing = findMissingLinks(seriesData, games, new Set(review.map(r => r.name)));
    for (const m of missing) {
      console.log(`  🔎 « ${m.name} » (${m.candidates.join(', ') || 'aucune fiche'}) : lien absent du site, à vérifier : ${m.urls.join(', ')}`);
    }
    if (!missing.length) console.log('\n  ✓ Tous les liens actifs de la liste sont sur une fiche');
    
    // 8. Sauvegarder dans le cache, en dernier : son commit dit à la tâche
    // quotidienne que tout est fait (check-rando-list-changes.js)
    if (!options.updateResourcesOnly && !options.dryRun) {
      await saveToCacheCollection(seriesData, commitHash, [...review, ...missing]);
    }
    
    console.log(`\n✅ Sync terminé avec succès${created.length ? ` (${created.length} jeu(x) créé(s) : ${created.join(', ')})` : ''}`);
    
  } catch (error) {
    console.error('\n❌ Erreur:', error);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
  }
  
  if (options.enrich && created.length) runEnrichment(created);
}

if (require.main === module) {
  main();
}

module.exports = {
  syncRepo, parseSeriesFiles, buildRandomizerIndex, normalizeGameName, randoListNamesUpdate, hackTitle,
  fullTitle, isApworldOfficialSite, randoListNames, leavingUpdate, collectRandoListGames, findNewGames, classifyNewGames, findMissingLinks, newGameDoc
};
