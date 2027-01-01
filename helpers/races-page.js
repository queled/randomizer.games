// The races list shows the races under way or open first, then the others, each from the
// latest. Two sorted queries read it straight from the indexes; ranking every race by
// status to sort them took more than half a second, several for the last pages.

const FIRST_STATUSES = ['in_progress', 'open'];

/**
 * Where a page lies in the two lists put end to end, `first` being the length of the
 * one that comes first.
 */
function splitPage({ page, limit, first }) {
  const start = (page - 1) * limit;
  const firstLimit = Math.max(0, Math.min(limit, first - start));
  return {
    first: { skip: start, limit: firstLimit },
    others: { skip: Math.max(0, start - first), limit: limit - firstLimit }
  };
}

/** The races of a page, and how many match in all. */
async function findRacesPage(Race, query, { page, limit }) {
  const latest = (filter, { skip, limit: count }) => (
    count > 0 ? Race.find(filter).sort({ startedAt: -1 }).skip(skip).limit(count).lean() : []
  );
  // Reading the size of the collection is immediate, counting its documents is not
  const total = Object.keys(query).length ? Race.countDocuments(query) : Race.estimatedDocumentCount();

  // One status asked: nothing to put first
  if (query.status) {
    const [races, count] = await Promise.all([latest(query, { skip: (page - 1) * limit, limit }), total]);
    return { races, total: count };
  }

  const firstQuery = { $and: [query, { status: { $in: FIRST_STATUSES } }] };
  const otherQuery = { $and: [query, { status: { $nin: FIRST_STATUSES } }] };
  const [first, count] = await Promise.all([Race.countDocuments(firstQuery), total]);
  // Past the last one: no need to look for them
  if ((page - 1) * limit >= count) return { races: [], total: count };
  const part = splitPage({ page, limit, first });
  const [firstRaces, otherRaces] = await Promise.all([latest(firstQuery, part.first), latest(otherQuery, part.others)]);
  return { races: [...firstRaces, ...otherRaces], total: count };
}

module.exports = { splitPage, findRacesPage };
