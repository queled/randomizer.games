const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const express = require('express');
const { readyJson, sendReadyJson } = require('../helpers/ready-json');

const value = { players: Array.from({ length: 50 }, (_, i) => ({ name: `Élan ${i}` })) };

async function withServer(run) {
  const ready = await readyJson(value);
  const app = express();
  app.get('/', (req, res) => sendReadyJson(req, res, ready));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    await run(`http://127.0.0.1:${server.address().port}/`);
  } finally {
    server.close();
  }
}

// http rather than fetch, which decodes the body and sets its own Accept-Encoding
const get = (url, headers) => new Promise((resolve, reject) => {
  require('http').get(url, { headers, agent: false }, (res) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  }).on('error', reject);
});

test('the same JSON in the encoding the browser asks for', () => withServer(async (url) => {
  const decoders = { 'gzip, deflate, br': ['br', zlib.brotliDecompressSync], gzip: ['gzip', zlib.gunzipSync], identity: [undefined, (body) => body] };
  for (const [accepted, [encoding, decode]] of Object.entries(decoders)) {
    const { status, headers, body } = await get(url, { 'Accept-Encoding': accepted });
    assert.equal(status, 200);
    assert.equal(headers['content-encoding'], encoding);
    assert.equal(headers['content-length'], String(body.length));
    assert.match(headers['content-type'], /^application\/json/);
    assert.match(headers.vary, /Accept-Encoding/i);
    assert.deepEqual(JSON.parse(decode(body)), value);
  }
}));

test('a browser that has it already gets an empty answer', () => withServer(async (url) => {
  const { headers: { etag } } = await get(url, { 'Accept-Encoding': 'br' });
  const again = await get(url, { 'Accept-Encoding': 'br', 'If-None-Match': etag });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  assert.equal((await get(url, { 'If-None-Match': 'W/"other"' })).status, 200);
}));
