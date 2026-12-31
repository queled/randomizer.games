// The links of a game as its page shows them: the official site, and the sites
// left once the outdated and the redundant ones are dropped.
const { pickOfficialSite } = require('./official-site');

// "archipelago" / "multiworld" for a link to one of these sites, else null
function multiworldHost(url) {
  return (String(url || '').match(/^https?:\/\/(?:www\.)?(archipelago|multiworld)\.gg(?:\/|$)/i) || [])[1]?.toLowerCase() || null;
}

// "host/owner/repo" of a link to a code repository, else null
function repoKey(url) {
  const m = String(url || '').match(/^https?:\/\/(?:www\.)?(github\.com|gitlab\.com|codeberg\.org)\/([^/?#]+)\/([^/?#]+)/i);
  return m ? `${m[1]}/${m[2]}/${m[3].replace(/\.git$/, '')}`.toLowerCase() : null;
}

// Archipelago link hosted elsewhere than archipelago.gg / multiworld.gg (GitHub…)
function isCommunityApworld(site) {
  return !!(site?.isArchipelago || site?.isMultiworld) && !multiworldHost(site.url);
}

function visibleResources(resources) {
  const { officialSite: chosen, sites = [], trackers = [], guides = [], other = [] } = resources || {};

  // Site officiel à afficher : celui choisi, sinon le seul site connu (jamais un fil Discord)
  const picked = pickOfficialSite(resources || {});
  const officialSite = picked && (picked === chosen ? picked : {
    url: picked.url,
    name: picked.name || 'Site officiel',
    isArchipelago: picked.isArchipelago || false
  });

  // Filtrer les sites obsolètes pour l'affichage, ainsi que les liens génériques
  // vers archipelago.gg / multiworld.gg (rando-list) quand le jeu a sa page sur ce site.
  // Les APWorlds communautaires d'autres sources (rando-list, ajout à la main) s'effacent
  // aussi derrière ces pages (sans être supprimés) ; ceux du tableur (source "apworld")
  // sont déjà triés par sync-community-apworlds.js, qui garde les variantes, et passent
  // devant les autres liens vers le même dépôt (rando-list), sans statut ni mention APWorld
  const apworldRepos = new Set(sites
    .filter(s => s.source === 'apworld' && !s.isObsolete)
    .map(s => repoKey(s.url)).filter(Boolean));
  const syncedHosts = new Set(sites
    .filter(s => s.source === 'archipelago')
    .map(s => multiworldHost(s.url)));
  const activeSites = sites.filter(s =>
    !s.isObsolete &&
    !(s.source !== 'archipelago' && syncedHosts.has(multiworldHost(s.url))) &&
    !(syncedHosts.size && s.source !== 'apworld' && isCommunityApworld(s)) &&
    !(s.source !== 'apworld' && apworldRepos.has(repoKey(s.url))));

  return { officialSite, hasMultiworldPage: syncedHosts.size > 0, sites: activeSites, trackers, guides, other };
}

// Discord servers and communities have their own tab, apart from the other resources
const isCommunityLink = (link) => ['discord', 'community'].includes(String(link?.type || '').toLowerCase());

module.exports = { visibleResources, isCommunityLink };
