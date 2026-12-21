const express = require('express');
const router = express.Router();
const { Race, Game } = require('../models');
const { validateObjectId } = require('../middleware/security');
const racetime = require('../services/racetime');
const {
  escapeRegex,
  buildCategoryResolutionContext,
  buildGameRacesQuery
} = require('../helpers/game-matching');

// Get all races
router.get('/', async (req, res, next) => {
  try {
    const { category, tournamentId, status, limit = 50, page = 1 } = req.query;

    const query = {};

    // Filter by status before paginating (values used by the races page)
    if (['open', 'in_progress', 'finished'].includes(status)) {
      query.status = status;
    }
    
    // A game id resolves to all of its racetime categories, using the same rules as the game pages,
    // and to the multiworld races played with it
    if (typeof category === 'string' && category) {
      const categoryLower = String(category).toLowerCase().trim();
      const games = await Game.find().select('id integrations.racetime').lean();
      const gameDoc = games.find(g => String(g.id || '').toLowerCase() === categoryLower);
      if (gameDoc) {
        // Its multiworld races too (racetime.gg/archipelago)
        Object.assign(query, buildGameRacesQuery(gameDoc, categoryLower, buildCategoryResolutionContext(games)));
      } else {
        // Direct, case-insensitive exact match only (no prefix match)
        query.category = { $regex: new RegExp(`^${escapeRegex(category)}$`, 'i') };
      }
    }
    
    if (typeof tournamentId === 'string' && tournamentId) query.tournamentId = tournamentId;
    // A race page opened from its racetime.gg room path, stored with a leading slash
    if (typeof req.query.url === 'string' && req.query.url) {
      const path = '/' + req.query.url.replace(/^https?:\/\/(?:www\.)?racetime\.gg/i, '').split('/').filter(Boolean).join('/');
      query.url = path;
    }

    // Use aggregation to prioritize ongoing/open races
    const races = await Race.aggregate([
      { $match: query },
      {
        $addFields: {
          // Add a priority field: 0 for ongoing/open, 1 for others
          priority: {
            $cond: {
              if: { $in: ['$status', ['in_progress', 'open']] },
              then: 0,
              else: 1
            }
          }
        }
      },
      { $sort: { priority: 1, startedAt: -1 } },
      { $skip: (parseInt(page) - 1) * parseInt(limit) },
      { $limit: parseInt(limit) },
      { $project: { priority: 0 } } // Remove the priority field from output
    ]);

    const total = await Race.countDocuments(query);

    res.json({
      races,
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (error) {
    next(error);
  }
});

// Get race by ID
router.get('/:id', validateObjectId('id'), async (req, res, next) => {
  try {
    const race = await Race.findById(req.params.id);
    
    if (!race) {
      return res.status(404).json({ error: 'Race not found' });
    }

    res.json(race);
  } catch (error) {
    next(error);
  }
});

// Live Twitch streams of the entrants, read from racetime (open or ongoing races only)
const LIVE_STATUSES = new Set(['open', 'invitational', 'in_progress']);
const STREAMS_CACHE_TTL = 60 * 1000;
const streamsCache = new Map();

router.get('/:id/streams', validateObjectId('id'), async (req, res, next) => {
  try {
    const race = await Race.findById(req.params.id).select('status url').lean();
    if (!race) {
      return res.status(404).json({ error: 'Race not found' });
    }
    if (!LIVE_STATUSES.has(race.status) || !race.url) {
      return res.json({ streams: [] });
    }

    const cached = streamsCache.get(race.url);
    if (cached && cached.expires > Date.now()) {
      return res.json({ streams: cached.streams });
    }

    let streams = [];
    try {
      streams = await racetime.getLiveStreams(race.url);
    } catch (error) {
      console.error(`Error fetching live streams for ${race.url}:`, error.message);
    }
    // Drop expired entries so the cache doesn't grow with old races
    for (const [url, entry] of streamsCache) {
      if (entry.expires <= Date.now()) streamsCache.delete(url);
    }
    streamsCache.set(race.url, { streams, expires: Date.now() + STREAMS_CACHE_TTL });
    res.json({ streams });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
