// Avatars kept on the server: each one is downloaded once from racetime.gg or Twitch,
// reduced, then sent from disk. Downloading it at every view took about half a second
// each, for pictures often ten times heavier than needed.

const crypto = require('crypto');
const fs = require('fs/promises');
const sharp = require('sharp');
const { cachePath, writeCacheFile } = require('../helpers/cache-files');

// Twice the largest size an avatar is shown at (200 px on the player page)
const AVATAR_SIZE = 400;
const AVATAR_QUALITY = 82;
// A small file can hold a picture too large to decode
const MAX_PIXELS = 50e6;
// All the frames of an animation together; beyond, only its first frame is kept
const MAX_ANIMATION_PIXELS = 16e6;
// Deleted after that, then downloaded again if someone needs it: the avatars nobody
// looks at, or that their owner removed, do not stay
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
// Several times what the players need. The address of an avatar names any Twitch channel:
// asking for thousands of them must not fill the disk
const MAX_KEPT = 30000;

const loading = new Map();
const avatarFile = (key) => cachePath('avatars', crypto.createHash('sha1').update(key).digest('hex'));

/** The type of a picture from its first bytes, null when it is not one (HTML, SVG…). */
function imageType(bytes) {
  const ascii = (start, end) => bytes.toString('latin1', start, end);
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(0, 4) === 'GIF8') return 'image/gif';
  if (ascii(0, 4) === '\x89PNG') return 'image/png';
  if (ascii(0, 3) === '\xff\xd8\xff') return 'image/jpeg';
  if (ascii(4, 12) === 'ftypavif') return 'image/avif';
  if (ascii(0, 2) === 'BM') return 'image/bmp';
  return null;
}

/** A picture as an avatar: reduced to WebP, or as it is when that is not lighter or cannot be done. */
async function toAvatar(picture) {
  if (!imageType(picture)) throw new Error('Not a picture');
  try {
    const { width, height, pages = 1 } = await sharp(picture).metadata();
    const animated = pages > 1 && width * height * pages <= MAX_ANIMATION_PIXELS;
    const reduced = await sharp(picture, { animated, limitInputPixels: MAX_PIXELS })
      .rotate()
      .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', withoutEnlargement: true })
      .webp({ quality: AVATAR_QUALITY })
      .toBuffer();
    return reduced.length < picture.length ? reduced : picture;
  } catch (error) {
    // A format or a file sharp cannot read: browsers may still show it
    return picture;
  }
}

async function loadAvatar(file, load) {
  const picture = await load();
  const avatar = picture ? await toAvatar(picture) : null;
  await writeCacheFile(file, avatar || '').catch((error) => console.warn('Avatar not kept:', error.message));
  return avatar;
}

/**
 * The avatar `key` stands for, as { bytes, type }, or null when there is none.
 * `load` downloads it: the bytes of the picture, or null when there is none (this is
 * kept too). When it throws, nothing is kept and the error goes to the caller.
 * An avatar older than `maxAge` is still given while it is downloaded again.
 */
async function getAvatar(key, load, { maxAge = Infinity } = {}) {
  const file = avatarFile(key);
  const loadOnce = () => {
    if (!loading.has(file)) loading.set(file, loadAvatar(file, load).finally(() => loading.delete(file)));
    return loading.get(file);
  };

  let bytes;
  try {
    const [content, { mtimeMs }] = await Promise.all([fs.readFile(file), fs.stat(file)]);
    bytes = content.length ? content : null;
    if (Date.now() - mtimeMs > maxAge) loadOnce().catch(() => {});
  } catch (error) {
    bytes = await loadOnce();
  }
  return bytes && { bytes, type: imageType(bytes) };
}

/** Deletes the avatars kept for too long, and the oldest ones beyond `maxKept`. */
async function dropOldAvatars({ maxKept = MAX_KEPT } = {}) {
  const avatars = [];
  for (const name of await fs.readdir(cachePath('avatars')).catch(() => [])) {
    const file = cachePath('avatars', name);
    const stat = await fs.stat(file).catch(() => null);
    if (stat) avatars.push({ file, savedAt: stat.mtimeMs });
  }
  avatars.sort((a, b) => b.savedAt - a.savedAt);
  for (const [rank, { file, savedAt }] of avatars.entries()) {
    if (rank >= maxKept || Date.now() - savedAt > KEPT_MS) await fs.unlink(file).catch(() => {});
  }
}

module.exports = { getAvatar, dropOldAvatars, toAvatar, imageType };
