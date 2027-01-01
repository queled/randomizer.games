const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { getAvatar, dropOldAvatars, toAvatar, imageType } = require('../services/avatar-cache');
const { cachePath } = require('../helpers/cache-files');

// An empty cache for each test
let dir;
test.beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'avatars-'));
  process.env.CACHE_DIR = dir;
});
test.afterEach(() => fs.rm(dir, { recursive: true, force: true }));

// Noise, which a PNG cannot compress: the avatar made of it is always lighter
function picture(width, height, format = 'png') {
  const pixels = Buffer.alloc(width * height * 3);
  let seed = 1;
  for (let i = 0; i < pixels.length; i++) {
    seed = (seed * 16807) % 2147483647;
    pixels[i] = seed >> 8;
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } }).toFormat(format).toBuffer();
}

// Makes the only avatar kept look as old as possible
async function age() {
  const [name] = await fs.readdir(cachePath('avatars'));
  await fs.utimes(cachePath('avatars', name), new Date(0), new Date(0));
}

test('a picture is known by its first bytes, whatever it is called', async () => {
  for (const format of ['png', 'jpeg', 'webp', 'gif']) {
    assert.equal(imageType(await picture(8, 8, format)), `image/${format}`);
  }
  assert.equal(imageType(Buffer.from('BM and the rest of a bitmap')), 'image/bmp');
  for (const text of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<!doctype html>', '']) {
    assert.equal(imageType(Buffer.from(text)), null);
  }
});

test('a large picture becomes a small square WebP', async () => {
  const avatar = await toAvatar(await picture(900, 600));
  const { format, width, height } = await sharp(avatar).metadata();
  assert.deepEqual([format, width, height], ['webp', 400, 400]);
});

test('a picture is sent as it is when it cannot be reduced, refused when it is not one', async () => {
  const tiny = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).gif().toBuffer();
  assert.ok((await toAvatar(tiny)).length <= tiny.length);
  const bitmap = Buffer.from('BM and the rest of a bitmap');
  assert.equal(await toAvatar(bitmap), bitmap);
  await assert.rejects(toAvatar(Buffer.from('<svg/>')), /Not a picture/);
});

test('an animation keeps its frames', async () => {
  const frames = await Promise.all([40, 90].map((size) => sharp(Buffer.alloc(600 * 600 * 3, size), { raw: { width: 600, height: 600, channels: 3 } }).png().toBuffer()));
  const animation = await sharp(frames, { join: { animated: true } }).gif().toBuffer();
  const avatar = await toAvatar(animation);
  assert.equal((await sharp(avatar).metadata()).pages, 2);
});

test('an avatar is downloaded once, even asked twice at the same time', async () => {
  const source = await picture(500, 500);
  let downloads = 0;
  const load = async () => { downloads++; return source; };
  const [first, second] = await Promise.all([getAvatar('once', load), getAvatar('once', load)]);
  const third = await getAvatar('once', load);
  assert.equal(downloads, 1);
  assert.equal(first.type, 'image/webp');
  assert.ok(first.bytes.length < source.length);
  assert.ok(first.bytes.equals(second.bytes) && first.bytes.equals(third.bytes));
});

test('a player without avatar is remembered, a site that does not answer is asked again', async () => {
  let asked = 0;
  assert.equal(await getAvatar('none', async () => { asked++; return null; }), null);
  assert.equal(await getAvatar('none', async () => { asked++; return null; }), null);
  assert.equal(asked, 1);

  await assert.rejects(getAvatar('down', async () => { throw new Error('no answer'); }), /no answer/);
  assert.equal((await getAvatar('down', () => picture(20, 20))).type, 'image/webp');
});

test('past its age, the avatar is given while the new one is downloaded', async () => {
  const day = { maxAge: 24 * 60 * 60 * 1000 };
  const old = await getAvatar('channel', () => picture(30, 30), day);
  await age();
  const given = await getAvatar('channel', () => picture(50, 50), day);
  assert.ok(given.bytes.equals(old.bytes));

  let width = 30;
  for (let tries = 0; width === 30 && tries < 100; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { bytes } = await getAvatar('channel', () => assert.fail('downloaded again'), day);
    ({ width } = await sharp(bytes).metadata());
  }
  assert.equal(width, 50);
});

test('avatars kept for a month are deleted, the others stay', async () => {
  await getAvatar('old', () => picture(20, 20));
  await age();
  await getAvatar('recent', () => picture(20, 20));
  await dropOldAvatars();
  assert.equal((await fs.readdir(cachePath('avatars'))).length, 1);
  await getAvatar('recent', () => assert.fail('downloaded again'));
});

test('beyond the number kept, the oldest avatars are deleted', async () => {
  await getAvatar('first', () => picture(20, 20));
  const [name] = await fs.readdir(cachePath('avatars'));
  await fs.utimes(cachePath('avatars', name), new Date(), new Date(Date.now() - 60 * 1000));
  await getAvatar('second', () => picture(20, 20));
  await getAvatar('third', () => picture(20, 20));
  await dropOldAvatars({ maxKept: 2 });
  assert.equal((await fs.readdir(cachePath('avatars'))).length, 2);
  await getAvatar('second', () => assert.fail('downloaded again'));
  await getAvatar('third', () => assert.fail('downloaded again'));
});
