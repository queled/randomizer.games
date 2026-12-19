#!/usr/bin/env node
/**
 * Games of the site that have no history yet (public/data/history/<id>.json)
 * and are not in data/history-skipped.json, oldest first, with what is known
 * of them: names, links, origin. Read from the public API, so it needs no
 * database: the weekly scheduled task that writes the histories runs it.
 *
 * Usage:
 *   node scripts/history-candidates.js             # JSON, 15 games at most
 *   node scripts/history-candidates.js --limit 5
 *   node scripts/history-candidates.js --count     # how many are waiting
 */

const fs = require('fs');
const path = require('path');

const API = process.env.SITE_API || 'https://randomizer.games/api/games';
const ROOT = path.join(__dirname, '..');
const HISTORY_DIR = path.join(ROOT, 'public', 'data', 'history');
const SKIPPED = path.join(ROOT, 'data', 'history-skipped.json');

function pending(games, historyIds, skippedIds) {
  return games
    .filter(game => game.enabled !== false)
    .filter(game => !historyIds.has(game.id.toLowerCase()) && !skippedIds.has(game.id))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id));
}

function describe(game) {
  const r = game.resources || {};
  const links = [
    r.officialSite?.url && { kind: 'officialSite', url: r.officialSite.url },
    ...['sites', 'trackers', 'guides', 'other'].flatMap(kind => (r[kind] || []).map(link => ({ kind, url: link.url, name: link.name, source: link.source })))
  ].filter(Boolean).filter((link, i, all) => all.findIndex(o => o.url === link.url) === i);
  const i = game.integrations || {};
  return {
    id: game.id,
    name: game.name,
    officialName: game.official?.name,
    releaseYear: game.official?.releaseYear,
    origin: game.source?.origin,
    createdAt: game.createdAt,
    randoListNames: [i.randoList?.gameName, ...(i.randoList?.gameNames || [])].filter(Boolean),
    apworldNames: i.apworld?.gameNames || [],
    archipelagoWorld: i.archipelago?.enabled ? i.archipelago.gameName : undefined,
    racetime: i.racetime?.gameSlug || undefined,
    links,
    page: `https://randomizer.games/games/${game.id}`
  };
}

async function main() {
  const args = process.argv.slice(2);
  const limitIndex = args.indexOf('--limit');
  const limit = limitIndex !== -1 ? Number(args[limitIndex + 1]) : 15;

  const response = await fetch(API);
  if (!response.ok) throw new Error(`${API} : HTTP ${response.status}`);
  const { games } = await response.json();
  const historyIds = new Set(fs.readdirSync(HISTORY_DIR).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5).toLowerCase()));
  const skippedIds = new Set(Object.keys(JSON.parse(fs.readFileSync(SKIPPED, 'utf8')).games || {}));
  const list = pending(games, historyIds, skippedIds);

  if (args.includes('--count')) {
    console.log(list.length);
    return;
  }
  console.log(JSON.stringify({ waiting: list.length, games: list.slice(0, limit).map(describe) }, null, 2));
}

if (require.main === module) {
  main().catch(error => {
    console.error(`❌ ${error.message}`);
    process.exit(1);
  });
}

module.exports = { pending, describe };
