// The tabs of a game page: an empty tab is not shown, and the page opens on the
// one that tells the most. services/seo-pages.js applies this to the HTML;
// public/js/game-detail.js corrects what was not known when the page was sent
// (racetime.gg leaderboards, live streams, counts of a server just started).
const { isCommunityLink } = require('./game-resources');

/**
 * `ranked`: whether racetime.gg ranks players of the game, null when it was not
 * asked yet; `stats`: the game's counts, null when they are not computed yet.
 *
 * Returns { hidden: the empty tabs, open: the tab the page opens on, next: the
 * one it opens on if the leaderboards turn out empty, moreResources: whether
 * there are links besides the official one }.
 */
function gameTabs({ game, resources, stats, racetimeSlugs, ranked, hasHistory, hasMarathonRuns, liveStreams }) {
  const links = [resources.officialSite, ...resources.sites, ...resources.trackers, ...resources.guides, ...resources.other].filter((link) => link?.url);
  const others = links.filter((link) => !isCommunityLink(link));
  const moreResources = others.some((link) => link.url !== resources.officialSite?.url);

  // true, false, or null when it is not known yet
  const filled = {
    // Not asked yet: a game raced on racetime.gg most often has a leaderboard
    leaderboards: racetimeSlugs.length ? (ranked ?? (stats ? stats.totalRaces > 0 : null)) : false,
    categories: Boolean(racetimeSlugs.length || game.categories?.length || game.categorySettings?.length),
    streams: Boolean(hasMarathonRuns || liveStreams > 0),
    community: links.length > others.length,
    resources: others.length > 0,
    stats: stats ? Boolean(stats.totalRaces || stats.totalTournaments) : null,
    history: Boolean(hasHistory)
  };

  // Resources with nothing but the link of the main button come after the history
  const order = [...(moreResources ? ['resources', 'history'] : ['history', 'resources']), 'categories', 'community', 'streams', 'stats'];
  const next = order.find((tab) => filled[tab]) || 'resources';
  return {
    hidden: Object.keys(filled).filter((tab) => filled[tab] === false && tab !== next),
    open: filled.leaderboards ? 'leaderboards' : next,
    next,
    moreResources
  };
}

module.exports = { gameTabs };
