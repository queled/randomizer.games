// A large JSON answer, the same for every visitor: serialized and compressed once,
// when it is computed. Doing both at each request took a few tenths of a second.

const crypto = require('crypto');
const { promisify } = require('util');
const zlib = require('zlib');

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
const BROTLI_QUALITY = 6;

async function readyJson(value) {
  const body = Buffer.from(JSON.stringify(value));
  const [br, gz] = await Promise.all([
    brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } }),
    gzip(body)
  ]);
  return {
    // Weak: the three encodings share it
    etag: `W/"${crypto.createHash('sha1').update(body).digest('base64url')}"`,
    encodings: { br, gzip: gz, identity: body }
  };
}

function sendReadyJson(req, res, ready) {
  res.vary('Accept-Encoding');
  res.set('ETag', ready.etag);
  // The browser has this very answer already
  if (req.fresh) return res.status(304).end();

  const encoding = ['br', 'gzip'].find((name) => req.acceptsEncodings(name)) || 'identity';
  if (encoding !== 'identity') res.set('Content-Encoding', encoding);
  res.type('json');
  res.set('Content-Length', String(ready.encodings[encoding].length));
  return res.end(ready.encodings[encoding]);
}

module.exports = { readyJson, sendReadyJson };
