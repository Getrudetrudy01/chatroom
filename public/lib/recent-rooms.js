import { storage } from './storage.js';

/**
 * The rooms this browser has been in, newest first, kept only in this
 * browser so the home page can list them. At most MAX rooms.
 */
const KEY = 'recentRooms';
const MAX = 8;

export function recentRooms() {
  try { return JSON.parse(storage.get(KEY)) || []; } catch { return []; }
}

/** Replaces the whole list, keeping only the fields the home page shows. */
export function saveRecentRooms(rooms) {
  const entries = rooms.map(({ id, name, opensAt, expiresAt }) => ({ id, name, opensAt, expiresAt }));
  storage.set(KEY, JSON.stringify(entries.slice(0, MAX)));
}

/** Puts a room at the top of the list. */
export function rememberRoom(room) {
  saveRecentRooms([room, ...recentRooms().filter((r) => r.id !== room.id)]);
}

export function forgetRoom(id) {
  saveRecentRooms(recentRooms().filter((r) => r.id !== id));
}
