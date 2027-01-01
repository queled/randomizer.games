/**
 * A value that takes seconds to compute, kept in memory. Once older than `ttl` it is
 * still given while a new one is computed in the background: only the first caller
 * after a start waits for it, and nobody does with keepReady.
 */
function staleCache(name, compute, ttl) {
  let value = null;
  let expiresAt = 0;
  let running = null;

  // Callers at the same time share one computation
  function refresh() {
    if (!running) {
      running = Promise.resolve()
        .then(compute)
        .then((result) => {
          value = result;
          expiresAt = Date.now() + ttl;
          return result;
        })
        .finally(() => { running = null; });
    }
    return running;
  }

  function refreshBehind() {
    return refresh().catch((error) => console.warn(`Refresh of ${name} failed:`, error?.message || error));
  }

  /** The value when it is computed already, else null: for what must not wait for it. */
  function peek() {
    if (value !== null && expiresAt <= Date.now()) refreshBehind();
    return value;
  }

  async function get() {
    return value === null ? refresh() : peek();
  }

  /**
   * What the value is computed from has changed: computed again now, or right after the
   * computation under way, which may have read the data before the change.
   */
  function invalidate() {
    if (running) running.then(refreshBehind, refreshBehind);
    else refreshBehind();
  }

  /**
   * Computed now, then in production each time it gets old, whether someone asks for it
   * or not: a computation slows the whole site down, and the first visit after a quiet
   * time used to set it off, then to wait for it. Counted from the end of the last one,
   * so that the values started together do not stay in step.
   */
  async function keepReady() {
    await refreshBehind();
    if (process.env.NODE_ENV === 'production') setTimeout(keepReady, ttl).unref();
  }

  return { get, peek, invalidate, keepReady };
}

module.exports = { staleCache };
