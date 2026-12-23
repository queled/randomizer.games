const axios = require('axios');
const { computeProvisionalRanks, strongestFirst } = require('../helpers/provisional-ranks');
const { calculateTournamentStatus } = require('../helpers/tournament-status');

// 50 keeps team entrants and nested set slots well under start.gg's 1000-object request limit.
const EVENT_PAGE_SIZE = 50;
// start.gg allows 80 requests per minute per token: big events take many pages each
const MIN_REQUEST_INTERVAL_MS = 800;
const RATE_LIMIT_RETRY_MS = 60 * 1000;
const RATE_LIMIT_RETRIES = 2;
// Waits before trying again after a passing failure (timeout, network error, HTTP 5xx)
const OUTAGE_RETRY_DELAYS_MS = [5 * 1000, 30 * 1000];
// Set once a query failed despite its retries: the next ones fail at once until start.gg answers
// again, so that a long outage does not use up the time of the whole job
let apiDown = false;
let lastRequestAt = 0;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// No response at all, or an error on start.gg's side; 4xx and GraphQL errors are final
const isPassingFailure = error => (error.response ? error.response.status >= 500 : Boolean(error.code));

const PARTICIPANT_FIELDS = 'gamerTag prefix user { id name slug }';
const ENTRANT_FIELDS = `id name initialSeedNum participants { ${PARTICIPANT_FIELDS} }`;
const STANDING_FIELDS = `placement entrant { id name participants { ${PARTICIPANT_FIELDS} } }`;
const SET_FIELDS = `
  id round displayScore winnerId completedAt state
  phaseGroup { id displayIdentifier phase { id name } }
  slots { entrant { id name } }
`;

/**
 * start.gg ranks whoever reached a later phase first. With parallel final brackets
 * (e.g. Swiss → Gold + Silver), the Silver players are therefore placed above the Gold ones
 * when Silver comes later in phaseOrder. Re-rank such brackets when their order is clear: by
 * their names, or else the bracket whose players won more in the stage feeding it comes first.
 * Ties inside a bracket are kept; brackets of unclear order keep start.gg's placements.
 */
function rankParallelBrackets(standings, phases, sets) {
  if (!standings.length || phases.length < 3 || !sets.length) return standings;

  const orderOf = new Map(phases.map(p => [String(p.id), p.phaseOrder || 0]));
  const nameOf = new Map(phases.map(p => [String(p.id), p.name]));
  const playersOf = new Map(phases.map(p => [String(p.id), new Set()]));
  const winsIn = new Map(); // `${phaseId}|${entrantId}` → wins
  for (const set of sets) {
    const phaseId = set.phaseGroup?.phase?.id != null ? String(set.phaseGroup.phase.id) : null;
    if (!playersOf.has(phaseId)) continue;
    for (const slot of set.slots || []) {
      const entrantId = slot.entrant?.id != null ? String(slot.entrant.id) : null;
      if (!entrantId) continue;
      playersOf.get(phaseId).add(entrantId);
      if (String(set.winnerId) === entrantId) {
        const key = `${phaseId}|${entrantId}`;
        winsIn.set(key, (winsIn.get(key) || 0) + 1);
      }
    }
  }

  // Each later phase is fed by the earlier phase sharing the most players with it
  const overlap = (a, b) => [...playersOf.get(a)].filter(id => playersOf.get(b).has(id)).length;
  const children = new Map();
  for (const phaseId of playersOf.keys()) {
    let parent = null;
    let best = 0;
    for (const earlier of playersOf.keys()) {
      if (orderOf.get(earlier) >= orderOf.get(phaseId)) continue;
      const shared = overlap(phaseId, earlier);
      if (shared > best) { best = shared; parent = earlier; }
    }
    if (parent) children.set(parent, [...(children.get(parent) || []), phaseId]);
  }

  // phaseId → { level, tier } for brackets played side by side by disjoint players
  const placeOf = new Map();
  for (const [parent, siblings] of children) {
    if (siblings.length < 2) continue;
    const disjoint = siblings.every(a => siblings.every(b => a === b || !overlap(a, b)));
    if (!disjoint) continue;
    const strength = phaseId => {
      const players = [...playersOf.get(phaseId)];
      return players.reduce((sum, id) => sum + (winsIn.get(`${parent}|${id}`) || 0), 0) / (players.length || 1);
    };
    // Order unclear (same names level, same strength): start.gg's placements stay
    const ordered = strongestFirst(siblings, phaseId => nameOf.get(phaseId), strength);
    if (!ordered) continue;
    const level = Math.min(...siblings.map(id => orderOf.get(id)));
    ordered.forEach((phaseId, tier) => placeOf.set(phaseId, { level, tier }));
  }
  if (!placeOf.size) return standings;

  // Bucket = the last stage an entrant played; buckets keep start.gg's order inside them
  const bucketOf = standing => {
    const entrantId = String(standing.entrant?.id);
    let last = null;
    for (const phaseId of playersOf.keys()) {
      if (playersOf.get(phaseId).has(entrantId) && (!last || orderOf.get(phaseId) > orderOf.get(last))) last = phaseId;
    }
    if (!last) return { level: -1, tier: 0 };
    return placeOf.get(last) || { level: orderOf.get(last), tier: 0 };
  };
  const ranked = standings
    .map(standing => ({ standing, bucket: bucketOf(standing) }))
    .sort((a, b) => b.bucket.level - a.bucket.level || a.bucket.tier - b.bucket.tier
      || (a.standing.placement || 0) - (b.standing.placement || 0));

  let offset = 0;
  return ranked.map(({ standing, bucket }, index) => {
    const prev = ranked[index - 1];
    const sameBucket = prev && prev.bucket.level === bucket.level && prev.bucket.tier === bucket.tier;
    if (!sameBucket) offset = index;
    const firstTied = ranked.findIndex((entry, i) => i >= offset && entry.bucket.level === bucket.level
      && entry.bucket.tier === bucket.tier && entry.standing.placement === standing.placement);
    return { ...standing, placement: firstTied + 1 };
  });
}

class StartGGAPI {
  constructor() {
    this.apiToken = process.env.STARTGG_API_TOKEN;
    this.baseURL = 'https://api.start.gg/gql/alpha';
  }

  /**
   * Execute a GraphQL query
   */
  async query(query, variables = {}, attempt = 0) {
    const wait = lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();

    try {
      const response = await axios.post(
        this.baseURL,
        {
          query,
          variables
        },
        {
          headers: {
            'Authorization': `Bearer ${this.apiToken}`,
            'Content-Type': 'application/json'
          },
          timeout: 30000
        }
      );

      apiDown = false;

      if (response.data.errors) {
        console.error('GraphQL errors:', response.data.errors);
        throw new Error(response.data.errors[0].message);
      }

      return response.data.data;
    } catch (error) {
      if (error.response?.status === 429 && attempt < RATE_LIMIT_RETRIES) {
        console.warn(`Start.gg rate limit reached, retrying in ${RATE_LIMIT_RETRY_MS / 1000}s`);
        await sleep(RATE_LIMIT_RETRY_MS);
        return this.query(query, variables, attempt + 1);
      }
      if (isPassingFailure(error)) {
        const delay = OUTAGE_RETRY_DELAYS_MS[attempt];
        if (!apiDown && delay) {
          console.warn(`Start.gg unavailable (${error.message}), retrying in ${delay / 1000}s`);
          await sleep(delay);
          return this.query(query, variables, attempt + 1);
        }
        apiDown = true;
      }
      console.error('Start.gg API error:', error.response?.data || error.message);
      throw error;
    }
  }

  /**
   * Get tournament by slug
   * Example slug: "tournament/my-tournament"
   */
  async getTournament(slug, { details = true } = {}) {
    const query = `
      query TournamentQuery($slug: String!) {
        tournament(slug: $slug) {
          id
          name
          slug
          startAt
          endAt
          numAttendees
          venueAddress
          events {
            id
            name
            slug
            startAt
            numEntrants
            state
            type
            videogame {
              id
              name
              displayName
            }
            phases {
              id
              name
              numSeeds
              bracketType
              phaseOrder
              state
              groupCount
            }
          }
        }
      }
    `;

    const data = await this.query(query, { slug });
    if (!data.tournament) return null;

    // Heavy connections are fetched per event in small pages: one big query exceeds the 1000-object limit.
    for (const event of details ? data.tournament.events || [] : []) {
      event.entrants = { nodes: await this.fetchEventPages(event.id, 'entrants', ENTRANT_FIELDS) };
      event.standings = { nodes: await this.fetchEventPages(event.id, 'standings', STANDING_FIELDS) };
      const sets = await this.fetchEventPages(event.id, 'sets', SET_FIELDS, 'sortType: STANDARD');
      event.sets = { nodes: sets, pageInfo: { total: sets.length, totalPages: Math.ceil(sets.length / EVENT_PAGE_SIZE) } };
    }

    return this.formatTournament(data.tournament);
  }

  /**
   * Fetch every page of an event connection (entrants, standings or sets).
   */
  async fetchEventPages(eventId, connection, nodeFields, extraArgs = '') {
    const query = `
      query EventPage($eventId: ID!, $page: Int!, $perPage: Int!) {
        event(id: $eventId) {
          ${connection}(${connection === 'sets' ? 'page: $page, perPage: $perPage' : 'query: { page: $page, perPage: $perPage }'}${extraArgs ? `, ${extraArgs}` : ''}) {
            pageInfo { totalPages }
            nodes { ${nodeFields} }
          }
        }
      }
    `;

    const nodes = [];
    let totalPages = 1;
    for (let page = 1; page <= totalPages; page++) {
      const data = await this.query(query, { eventId, page, perPage: EVENT_PAGE_SIZE });
      const result = data.event?.[connection];
      totalPages = result?.pageInfo?.totalPages || 1;
      nodes.push(...(result?.nodes || []));
    }
    return nodes;
  }

  /**
   * Entrants of one event, with their players.
   */
  async getEventEntrants(eventId) {
    return this.fetchEventPages(eventId, 'entrants', ENTRANT_FIELDS);
  }

  /**
   * Get event with bracket details
   */
  async getEvent(eventId) {
    const query = `
      query EventQuery($eventId: ID!) {
        event(id: $eventId) {
          id
          name
          slug
          startAt
          numEntrants
          state
          videogame {
            id
            name
            displayName
          }
          standings(query: {
            perPage: 100
          }) {
            nodes {
              placement
              entrant {
                id
                name
                participants {
                  gamerTag
                  prefix
                  user {
                    id
                    name
                    slug
                  }
                }
              }
            }
          }
          sets(
            page: 1
            perPage: 100
            sortType: STANDARD
          ) {
            nodes {
              id
              completedAt
              round
              displayScore
              winnerId
              slots {
                entrant {
                  id
                  name
                  participants {
                    gamerTag
                  }
                }
              }
            }
          }
        }
      }
    `;

    const data = await this.query(query, { eventId });
    return this.formatEvent(data.event);
  }

  /**
   * Format tournament data to match our schema
   */
  formatTournament(tournament) {
    if (!tournament) return null;

    const endDate = tournament.endAt ? new Date(tournament.endAt * 1000) : null;
    return {
      id: tournament.id,
      name: tournament.name,
      slug: tournament.slug,
      startDate: tournament.startAt ? new Date(tournament.startAt * 1000) : null,
      endDate,
      numAttendees: tournament.numAttendees,
      venueAddress: tournament.venueAddress,
      // The tournament's end date tells a running event from one its organizer never closed
      events: tournament.events?.map(e => ({ ...this.formatEvent(e), endDate })) || [],
      source: 'startgg',
      sourceUrl: `https://start.gg/${tournament.slug}`
    };
  }

  /**
   * Format event data
   */
  formatEvent(event) {
    if (!event) return null;

    const formatted = {
      id: event.id,
      name: event.name,
      slug: event.slug,
      startDate: event.startAt ? new Date(event.startAt * 1000) : null,
      numEntrants: event.numEntrants,
      state: event.state,
      game: event.videogame ? {
        id: event.videogame.id,
        name: event.videogame.displayName || event.videogame.name
      } : null,
      // Entrants list (for active tournaments without standings yet)
      entrants: event.entrants?.nodes?.map(e => ({
        id: e.id,
        name: e.name,
        seed: e.initialSeedNum,
        participants: e.participants?.map(p => ({
          gamerTag: p.gamerTag,
          prefix: p.prefix,
          userId: p.user?.id,
          userName: p.user?.name,
          userSlug: p.user?.slug
        })) || []
      })) || [],
      standings: rankParallelBrackets(event.standings?.nodes || [], event.phases || [], event.sets?.nodes || []).map(s => ({
        placement: s.placement,
        entrantId: s.entrant.id,
        entrantName: s.entrant.name,
        participants: s.entrant.participants?.map(p => ({
          gamerTag: p.gamerTag,
          prefix: p.prefix,
          userId: p.user?.id,
          userName: p.user?.name,
          userSlug: p.user?.slug
        })) || []
      })) || [],
      // Phases/brackets info
      phases: event.phases?.map(p => ({
        id: p.id,
        name: p.name,
        bracketType: p.bracketType,
        phaseOrder: p.phaseOrder,
        numSeeds: p.numSeeds,
        groupCount: p.groupCount,
        state: p.state
      })) || [],
      // Sets/matches with phase info
      sets: event.sets?.nodes?.map(s => ({
        id: s.id,
        completedAt: s.completedAt ? new Date(s.completedAt * 1000) : null,
        round: s.round,
        displayScore: s.displayScore,
        winnerId: s.winnerId,
        state: s.state,
        phase: s.phaseGroup?.phase ? {
          id: s.phaseGroup.phase.id,
          name: s.phaseGroup.phase.name
        } : null,
        phaseGroup: s.phaseGroup ? {
          id: s.phaseGroup.id,
          displayIdentifier: s.phaseGroup.displayIdentifier
        } : null,
        entrants: s.slots?.map(slot => ({
          id: slot.entrant?.id,
          name: slot.entrant?.name,
          gamerTag: slot.entrant?.participants?.[0]?.gamerTag
        })) || []
      })) || [],
      setsTotal: event.sets?.pageInfo?.total || 0,
      setsTotalPages: event.sets?.pageInfo?.totalPages || 0
    };

    const teams = StartGGAPI.teamMembersByEntrant(formatted);
    for (const set of formatted.sets) {
      for (const entrant of set.entrants) {
        if (teams.has(String(entrant.id))) entrant.members = teams.get(String(entrant.id));
      }
    }
    return formatted;
  }

  /**
   * Team entrants (co-op events): entrant id → gamer tags of its players.
   * Solo entrants are left out.
   */
  static teamMembersByEntrant(event) {
    const teams = new Map();
    for (const entry of [...(event?.entrants || []), ...(event?.standings || [])]) {
      const entrantId = String(entry.id ?? entry.entrantId ?? '');
      const members = (entry.participants || []).map(p => p.gamerTag || p.userName).filter(Boolean);
      if (entrantId && members.length > 1 && !teams.has(entrantId)) teams.set(entrantId, members);
    }
    return teams;
  }

  /**
   * Name of the tournament made of one start.gg event: "Tournament - Event", or the
   * tournament name alone when it already ends with the event's ("Name Season 7 - Name Season 7").
   */
  static eventTournamentName(tournamentName, eventName) {
    const squash = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const event = squash(eventName);
    if (!eventName || (event.length >= 3 && squash(tournamentName).endsWith(event))) return tournamentName;
    return `${tournamentName} - ${eventName}`;
  }

  /**
   * One participant per player, from the standings (or the entrants before standings exist).
   * Players of a team entrant carry the team name.
   * @param matches the event's sets in the stored shape, when they carry more than start.gg
   *   gives (double forfeits): the provisional ranks are read from them
   */
  static buildParticipants(event, { matches = null } = {}) {
    const teams = StartGGAPI.teamMembersByEntrant(event);
    const participants = [];
    const seen = new Set();
    const sources = event?.standings?.length ? event.standings : event?.entrants || [];
    // While the event runs, ranks come from the sets played so far (none before the first one: start.gg
    // ties every pool player at the place they would get if knocked out now); an event left open
    // long after its end keeps start.gg's placements
    const running = event && calculateTournamentStatus({ startDate: event.startDate, endDate: event.endDate, state: event.state }) === 'en cours';
    const provisional = running && (event.sets || []).some(set => set.winnerId != null)
      ? computeProvisionalRanks(matches || (event.sets || []).map(set => ({
        phase: set.phase?.name || null,
        round: set.round,
        winnerId: set.winnerId,
        player1: { startggEntrantId: set.entrants?.[0]?.id },
        player2: { startggEntrantId: set.entrants?.[1]?.id }
      })), event.phases || [])
      : null;
    for (const entry of sources) {
      const entrantId = String(entry.entrantId ?? entry.id ?? '');
      const team = teams.has(entrantId) ? (entry.entrantName || entry.name) : null;
      for (const p of entry.participants || []) {
        const name = p.gamerTag || p.userName || 'Unknown';
        if (seen.has(name)) continue;
        seen.add(name);
        participants.push({
          name,
          seed: entry.seed || null,
          finalRank: (running ? provisional?.get(entrantId) : entry.placement) || null,
          startggUserId: p.userId,
          startggUserSlug: p.userSlug,
          prefix: p.prefix,
          ...(entrantId ? { startggEntrantId: entrantId } : {}),
          ...(team ? { team } : {})
        });
      }
    }
    return participants;
  }

  /**
   * Match side stored for a set slot (members only for team entrants).
   */
  static setPlayer(entrant) {
    return {
      startggEntrantId: entrant?.id,
      name: entrant?.name || 'TBD',
      ...(entrant?.members ? { members: entrant.members } : {})
    };
  }

  /**
   * Search tournaments by name/keyword.
   * @param {string} name - search term
   * @param {number} perPage - results per page (max 100)
   * @param {number} page - page number (1-based)
   * @param {Object} extraFilter - additional filter fields (afterDate, beforeDate, videogameIds…)
   * @returns {Object} { tournaments, totalPages, total }
   */
  async searchTournaments(name, { perPage = 25, page = 1, afterDate = null, beforeDate = null, videogameIds = null } = {}) {
    const filter = {};
    if (name) filter.name = name;
    if (afterDate) filter.afterDate = Math.floor(new Date(afterDate).getTime() / 1000);
    if (beforeDate) filter.beforeDate = Math.floor(new Date(beforeDate).getTime() / 1000);
    if (videogameIds && videogameIds.length) filter.videogameIds = videogameIds;

    const q = `
      query SearchTournaments($perPage: Int!, $page: Int!, $filter: TournamentPageFilter) {
        tournaments(query: {
          perPage: $perPage,
          page: $page,
          filter: $filter
        }) {
          pageInfo {
            total
            totalPages
            page
            perPage
          }
          nodes {
            id
            name
            slug
            startAt
            endAt
            numAttendees
            state
            events {
              id
              name
              slug
              numEntrants
              state
              videogame {
                id
                name
                displayName
              }
            }
          }
        }
      }
    `;

    const data = await this.query(q, { perPage, page, filter });
    const result = data.tournaments || {};
    return {
      tournaments: (result.nodes || []).map(t => StartGGAPI.formatTournamentPreview(t)),
      totalPages: result.pageInfo?.totalPages || 0,
      total: result.pageInfo?.total || 0
    };
  }

  /**
   * Search tournaments by videogame ID(s) on start.gg.
   * @param {Array<number>} videogameIds
   * @param {Object} options
   * @returns {Object} { tournaments, totalPages, total }
   */
  async searchTournamentsByGame(videogameIds, options = {}) {
    return this.searchTournaments(null, { ...options, videogameIds });
  }

  /**
   * A tournament as listed by a search or a user's tournaments (no sets nor entrants)
   */
  static formatTournamentPreview(t) {
    return {
      id: t.id,
      name: t.name,
      slug: t.slug,
      startDate: t.startAt ? new Date(t.startAt * 1000) : null,
      endDate: t.endAt ? new Date(t.endAt * 1000) : null,
      numAttendees: t.numAttendees,
      state: t.state,
      events: (t.events || []).map(e => ({
        id: e.id,
        name: e.name,
        slug: e.slug,
        numEntrants: e.numEntrants,
        state: e.state,
        game: e.videogame ? {
          id: e.videogame.id,
          name: e.videogame.displayName || e.videogame.name
        } : null
      }))
    };
  }

  /**
   * Owner (start.gg user id) of each tournament slug, read 20 slugs per request
   * @param {Array<string>} slugs - "tournament/<name>"
   * @returns {Map<string, string>} slug → owner id
   */
  async getTournamentOwners(slugs) {
    const owners = new Map();
    for (let i = 0; i < slugs.length; i += 20) {
      const chunk = slugs.slice(i, i + 20);
      const fields = chunk.map((slug, j) => `t${j}: tournament(slug: ${JSON.stringify(slug)}) { slug owner { id } }`).join('\n');
      const data = await this.query(`query TournamentOwners {\n${fields}\n}`);
      for (const tournament of Object.values(data || {})) {
        if (tournament?.owner?.id) owners.set(tournament.slug, String(tournament.owner.id));
      }
    }
    return owners;
  }

  /**
   * Tournaments a user organises (admin view), listed even when not discoverable in the search
   * @param {string} userId
   * @returns {Array} tournament previews
   */
  async getUserAdminTournaments(userId, { perPage = 20, maxPages = 25 } = {}) {
    const q = `
      query UserAdminTournaments($id: ID!, $perPage: Int!, $page: Int!) {
        user(id: $id) {
          tournaments(query: { perPage: $perPage, page: $page, filter: { tournamentView: "admin" } }) {
            pageInfo { totalPages }
            nodes {
              id name slug startAt endAt numAttendees state
              events { id name slug numEntrants state videogame { id name displayName } }
            }
          }
        }
      }
    `;
    const tournaments = [];
    for (let page = 1; page <= maxPages; page++) {
      const data = await this.query(q, { id: userId, perPage, page });
      const result = data?.user?.tournaments;
      tournaments.push(...(result?.nodes || []).map(t => StartGGAPI.formatTournamentPreview(t)));
      if (!result || page >= (result.pageInfo?.totalPages || 0)) break;
    }
    return tournaments;
  }

  /**
   * Extract tournament slug from start.gg URL
   */
  static extractSlugFromUrl(url) {
    // https://www.start.gg/tournament/my-tournament/events
    // => tournament/my-tournament
    const match = url.match(/start\.gg\/(tournament\/[^/]+)/);
    return match ? match[1] : null;
  }
}

module.exports = StartGGAPI;
