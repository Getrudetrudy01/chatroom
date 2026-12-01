/**
 * localStorage that never throws. It can be unavailable in private windows or
 * when site data is blocked, and nothing stored here is essential.
 */
export const storage = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* not essential */ }
  },
};
