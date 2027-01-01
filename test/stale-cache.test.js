const test = require('node:test');
const assert = require('node:assert/strict');
const { staleCache } = require('../helpers/stale-cache');

// A computation the test ends itself: call n gives `n`
function manual() {
  const calls = [];
  const compute = () => new Promise((resolve, reject) => { calls.push({ resolve, reject }); });
  return { calls, compute, end: (n) => calls[n - 1].resolve(n), fail: (n) => calls[n - 1].reject(new Error('no answer')) };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('callers before the first value share one computation', async () => {
  const { calls, compute, end } = manual();
  const cache = staleCache('test', compute, 1000);
  assert.equal(cache.peek(), null);
  const both = Promise.all([cache.get(), cache.get()]);
  await settle();
  assert.equal(calls.length, 1);
  end(1);
  assert.deepEqual(await both, [1, 1]);
  assert.equal(await cache.get(), 1);
  assert.equal(calls.length, 1);
});

test('an old value is given while the next one is computed', async () => {
  const { calls, compute, end } = manual();
  const cache = staleCache('test', compute, 0);
  const first = cache.get();
  await settle();
  end(1);
  assert.equal(await first, 1);
  assert.equal(await cache.get(), 1);
  assert.equal(cache.peek(), 1);
  await settle();
  assert.equal(calls.length, 2);
  end(2);
  await settle();
  assert.equal(cache.peek(), 2);
});

test('a failed refresh keeps the old value, a failed first computation is tried again', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { calls, compute, end, fail } = manual();
  const cache = staleCache('test', compute, 0);
  const first = cache.get();
  await settle();
  fail(1);
  await assert.rejects(first, /no answer/);
  const second = cache.get();
  await settle();
  end(2);
  assert.equal(await second, 2);
  assert.equal(await cache.get(), 2);
  await settle();
  fail(3);
  await settle();
  assert.equal(cache.peek(), 2);
  assert.equal(console.warn.mock.callCount(), 1);
  assert.equal(calls.length, 3);
});

test('a change during a computation leads to another one', async () => {
  const { calls, compute, end } = manual();
  const cache = staleCache('test', compute, 1000);
  const first = cache.get();
  await settle();
  cache.invalidate();
  cache.invalidate();
  end(1);
  assert.equal(await first, 1);
  await settle();
  assert.equal(calls.length, 2);
  end(2);
  await settle();
  assert.equal(cache.peek(), 2);

  // Without one under way, at once
  cache.invalidate();
  await settle();
  assert.equal(calls.length, 3);
  assert.equal(cache.peek(), 2);
  end(3);
  await settle();
  assert.equal(await cache.get(), 3);
});

// Kept ready in this environment, then one hour without a visit
async function keptReadyIn(environment, t) {
  const before = process.env.NODE_ENV;
  t.after(() => { if (before === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before; });
  process.env.NODE_ENV = environment;
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { calls, compute, end } = manual();
  const cache = staleCache('test', compute, 60 * 60 * 1000);
  cache.keepReady();
  await settle();
  end(1);
  await settle();
  assert.equal(cache.peek(), 1);
  t.mock.timers.tick(60 * 60 * 1000);
  await settle();
  return { calls, cache, end };
}

test('in production, a value kept ready is computed again without a visit', async (t) => {
  const { calls, cache, end } = await keptReadyIn('production', t);
  assert.equal(calls.length, 2);
  assert.equal(cache.peek(), 1);
  end(2);
  await settle();
  assert.equal(cache.peek(), 2);
});

test('elsewhere, a visit has it computed again', async (t) => {
  const { calls } = await keptReadyIn('development', t);
  assert.equal(calls.length, 1);
});
