const express = require('express');
const { whenConnected } = require('../config/database');
const router = express.Router();
const { setRelayedImageHeaders } = require('../middleware/security');
const { getAvatar, dropOldAvatars } = require('../services/avatar-cache');
const { getRacetimeProfile, racetimeUserIdFrom, fetchRacetimeImage, TWITCH_LOGIN_PATTERN } = require('../services/racetime-profile');
const { fetchTwitchAvatar } = require('./streams');

// Browsers keep an avatar an hour, then still show it while they ask for it again. A new
// racetime avatar shows up within the profile refresh delay (services/racetime-profile.js)
// plus this hour.
const AVATAR_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';
// No avatar because a site did not answer: asked again soon
const FAILURE_CACHE_CONTROL = 'public, max-age=300';
const DAY_MS = 24 * 60 * 60 * 1000;

whenConnected(() => {
  setTimeout(() => dropOldAvatars(), 60 * 1000).unref();
  setInterval(() => dropOldAvatars(), DAY_MS).unref();
});

// The address of a racetime avatar changes with the picture, that of a channel does not
const racetimeAvatar = (url) => getAvatar(url, () => fetchRacetimeImage(url));
const twitchAvatar = (login) => getAvatar(`twitch:${login}`, () => fetchTwitchAvatar(login), { maxAge: DAY_MS });

/**
 * GET /api/avatar?racetime=<user id or profile URL>&twitch=<login>
 * The player's racetime avatar, else their Twitch avatar, else 204 so the page keeps
 * its placeholder.
 */
router.get('/', async (req, res, next) => {
  try {
    const userId = racetimeUserIdFrom(req.query.racetime);
    const requestedTwitch = String(req.query.twitch || '').trim().toLowerCase();
    let twitch = TWITCH_LOGIN_PATTERN.test(requestedTwitch) ? requestedTwitch : null;
    let avatar = null;
    let failed = false;
    const orNone = (loading) => loading.catch(() => { failed = true; return null; });

    if (userId) {
      let profile = await getRacetimeProfile(userId, { allowStale: true });
      if (profile?.avatarUrl) avatar = await orNone(racetimeAvatar(profile.avatarUrl));
      if (profile?.avatarUrl && !avatar) {
        // The stored avatar no longer loads: the player has likely changed it
        profile = await getRacetimeProfile(userId, { force: true });
        if (profile?.avatarUrl) avatar = await orNone(racetimeAvatar(profile.avatarUrl));
      }
      twitch = twitch || profile?.twitch || null;
    }
    if (!avatar && twitch) avatar = await orNone(twitchAvatar(twitch));

    res.setHeader('Cache-Control', avatar || !failed ? AVATAR_CACHE_CONTROL : FAILURE_CACHE_CONTROL);
    if (!avatar) return res.status(204).end();
    setRelayedImageHeaders(res);
    res.type(avatar.type);
    res.send(avatar.bytes);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
