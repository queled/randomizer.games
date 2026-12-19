/**
 * Games a sync created from an outside list (community APWorlds, rando-list)
 * that left it: deleted a week later, with their cover and history, unless
 * something else holds them (another integration, a link, a tournament…).
 */

const fs = require('fs');
const path = require('path');
const { Game, Tournament, MarathonRun, Race } = require('../models');

// Days a game created for a list stays after it left: an entry renamed or put
// back meanwhile finds it again, with its cover and history
const ORPHAN_GRACE_DAYS = 7;
// More orphans at once: the list is more likely broken than emptied, none goes
const MAX_ORPHANS_PER_RUN = 30;
const INTEGRATIONS = ['racetime', 'randoList', 'apworld', 'archipelago', 'multiworld', 'speedrun', 'startgg', 'challonge'];

/**
 * What still holds a game besides the list it came from (its Twitch category
 * alone does not), null if nothing. own: the integration of that list.
 */
async function holds(game, own) {
  const i = game.integrations || {};
  // (on a game another list created, the schema's default "manual" means nothing without names)
  if (i.apworld?.confidence === 'manual' && (own === 'apworld' || i.apworld.gameNames?.length)) return 'APWorld rattaché à la main';
  const integration = INTEGRATIONS.find(k => k !== own && i[k]?.enabled);
  if (integration) return `intégration ${integration}`;
  if (i.racetime?.gameSlug || i.racetime?.gameSlugs?.length) return 'catégorie racetime';
  const list = ['sites', 'trackers', 'guides', 'other'].find(k => game.resources?.[k]?.length);
  if (list) return `resources.${list}`;
  if (game.resources?.officialSite?.url) return 'site officiel';
  if (await Tournament.exists({ $or: [{ game: game._id }, { gameId: game.id }, { gameSlug: game.id }] })) return 'tournoi';
  if (await MarathonRun.exists({ game: game._id })) return 'run de marathon';
  if (await Race.exists({ games: game.id })) return 'course multiworld';
  return null;
}

/**
 * Deletes the games created by `origin` whose `integration` left the list
 * ORPHAN_GRACE_DAYS ago, with nothing else on them (publish-assets commits the
 * removal of their cover and history).
 */
async function deleteOrphans({ origin, integration, listLabel, now, dryRun }) {
  const before = new Date(now - ORPHAN_GRACE_DAYS * 24 * 3600 * 1000);
  const candidates = await Game.find({
    'source.origin': origin,
    [`integrations.${integration}.enabled`]: { $ne: true },
    [`integrations.${integration}.leftAt`]: { $lte: before }
  }).lean();
  const orphans = [];
  for (const game of candidates) {
    const reason = await holds(game, integration);
    if (reason) console.log(`  ↪ ${game.id} sorti ${listLabel}, gardé : ${reason}`);
    else orphans.push(game);
  }
  if (!orphans.length) return [];
  if (orphans.length > MAX_ORPHANS_PER_RUN) {
    console.log(`\n⚠️ ${orphans.length} fiches sans rien de rattaché (${orphans.map(g => g.id).join(', ')}) : ` +
      `plus de ${MAX_ORPHANS_PER_RUN} d’un coup, aucune supprimée, à vérifier`);
    return [];
  }
  console.log(`\n🗑️ Fiches supprimées (sorties ${listLabel} depuis ${ORPHAN_GRACE_DAYS} jours, plus rien de rattaché) :`);
  for (const game of orphans) {
    console.log(`  - ${game.id} — ${game.name}`);
    if (dryRun) continue;
    await Game.deleteOne({ _id: game._id });
    for (const file of [`assets/covers/${game.id}.webp`, `data/history/${game.id}.json`]) {
      fs.rmSync(path.join(__dirname, '..', 'public', file), { force: true });
    }
  }
  return orphans.map(g => g.id);
}

module.exports = { ORPHAN_GRACE_DAYS, MAX_ORPHANS_PER_RUN, holds, deleteOrphans };
