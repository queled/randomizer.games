const mongoose = require('mongoose');

const RACE_STATUSES = ['open', 'in_progress', 'finished'];

/**
 * The filter of the races list (GET /api/runs) for its status, tournament and
 * racetime.gg room, or { error } when a value cannot be one.
 * The filter also goes to an aggregation, where Mongoose does not cast: the
 * tournament id must already be an ObjectId, or no race would match it.
 */
function buildRacesListFilter({ status, tournamentId, url } = {}) {
  const filter = {};

  if (RACE_STATUSES.includes(status)) filter.status = status;

  if (tournamentId !== undefined && tournamentId !== '') {
    if (typeof tournamentId !== 'string' || !/^[a-f0-9]{24}$/i.test(tournamentId)) {
      return { error: 'Invalid tournamentId' };
    }
    filter.tournamentId = new mongoose.Types.ObjectId(tournamentId);
  }

  // A race page opened from its racetime.gg room path, stored with a leading slash
  if (typeof url === 'string' && url) {
    filter.url = '/' + url.replace(/^https?:\/\/(?:www\.)?racetime\.gg/i, '').split('/').filter(Boolean).join('/');
  }

  return { filter };
}

module.exports = { buildRacesListFilter };
