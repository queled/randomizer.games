// Files the server can make again at any time, kept out of the repository so that a
// restart or a deployment does not lose them (avatars, the last live streams):
// CACHE_DIR, or ~/randomizer-cache.

const fs = require('fs/promises');
const os = require('os');
const path = require('path');

const cachePath = (...parts) => path.join(process.env.CACHE_DIR || path.join(os.homedir(), 'randomizer-cache'), ...parts);

// Written aside then renamed: a reader never finds half a file
async function writeCacheFile(file, content) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, content);
  await fs.rename(tmp, file);
}

module.exports = { cachePath, writeCacheFile };
