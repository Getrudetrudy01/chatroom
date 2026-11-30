'use strict';

/**
 * Sliding-window rate limiter keyed by any string (a visitor address, a
 * room and address, ...). Keeps at most `maxKeys` keys, dropping the
 * oldest, so a flood of new keys can't grow memory without bound.
 */
function createLimiter({ count, windowMs, maxKeys = 10_000, now = Date.now }) {
  const hits = new Map();

  function recent(key) {
    const t = now();
    return (hits.get(key) ?? []).filter((at) => t - at < windowMs);
  }

  return {
    /** Whether `key` is still under its limit, without counting a hit. */
    allowed(key) {
      return recent(key).length < count;
    },

    /** Counts a hit for `key`. Returns false (and counts nothing) when over the limit. */
    hit(key) {
      const list = recent(key);
      if (list.length >= count) return false;
      list.push(now());
      hits.delete(key); // re-insert so the most recently used keys are kept
      hits.set(key, list);
      if (hits.size > maxKeys) hits.delete(hits.keys().next().value);
      return true;
    },

    /** Milliseconds until `key` can be counted again (0 when it can now). */
    retryAfter(key) {
      const list = recent(key);
      return list.length < count ? 0 : Math.max(0, list[0] + windowMs - now());
    },
  };
}

module.exports = { createLimiter };
