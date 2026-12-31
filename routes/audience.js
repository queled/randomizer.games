/**
 * Page views and links followed to other sites, sent by the public pages
 * (public/js/footer.js) and counted in the Audience tab of the admin.
 * See services/audience.js.
 */

const express = require('express');
const router = express.Router();
const { recordView, recordClick, NOT_AUDIENCE_COOKIE } = require('../services/audience');

const SITE_HOST = new URL(process.env.SITE_URL || 'https://randomizer.games').host;

const shortText = (value, length) => (typeof value === 'string' ? value.slice(0, length) : '');

const count = (record) => async (req, res) => {
  // Always answered at once: the page does not wait for it
  res.status(204).end();
  // The admin's own browsing is not audience, logged in or not
  if (req.cookies?.adminSession || req.cookies?.[NOT_AUDIENCE_COOKIE]) return;
  const { path, referrer, to } = req.body || {};
  if (typeof path !== 'string' || path.length > 300) return;
  try {
    await record({
      pathname: path,
      referrer: shortText(referrer, 500),
      to: shortText(to, 300),
      ip: req.ip,
      userAgent: String(req.get('user-agent') || '').slice(0, 500),
      at: new Date(),
      siteHost: SITE_HOST
    });
  } catch (error) {
    console.error('Audience: visit not saved:', error.message);
  }
};

/**
 * POST /api/seen { path, referrer }
 */
router.post('/', count(recordView));

/**
 * POST /api/seen/out { path, to }: a link to another site followed from a page
 */
router.post('/out', count(recordClick));

module.exports = router;
