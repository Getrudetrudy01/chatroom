'use strict';

/**
 * The server's clock, as best this browser can tell. Room times (when a room
 * opens and burns out) come from the server, so countdowns must compare them
 * with the server's "now", not this device's clock, which may be minutes off.
 *
 * Every reply that carries `serverNow` updates the estimate. The last estimate
 * is remembered between pages so countdowns start out corrected.
 */
const serverClock = (() => {
  const KEY = 'clockOffset';
  let offset = 0;
  try { offset = Number(localStorage.getItem(KEY)) || 0; } catch { /* storage blocked */ }

  return {
    /**
     * Records the server's time from a reply. Pass when the request was sent,
     * if known: the server read its clock about halfway through the round trip.
     */
    sync(serverNow, sentAt) {
      if (!Number.isFinite(serverNow)) return;
      const receivedAt = Date.now();
      const local = Number.isFinite(sentAt) ? (sentAt + receivedAt) / 2 : receivedAt;
      offset = Math.round(serverNow - local);
      try { localStorage.setItem(KEY, String(offset)); } catch { /* not essential */ }
    },

    /** Current time on the server's clock, in milliseconds. */
    now() {
      return Date.now() + offset;
    },

    /** How far ahead (+) or behind (-) the server is, in milliseconds. */
    offset() {
      return offset;
    },
  };
})();

if (typeof module !== 'undefined') module.exports = { serverClock };
