/** Formatting shared by the home page and the room page. */

export const MINUTE = 60 * 1000;

export function formatTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** "2h 5m" or "5m", rounding up so a room with seconds left still shows 1m. */
export function formatRemaining(ms) {
  const minutes = Math.max(0, Math.ceil(ms / MINUTE));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

/** Countdown with seconds once it's close, for the "opens in" screen. */
export function formatUntil(ms) {
  if (ms >= 60 * MINUTE) return formatRemaining(ms);
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

export function formatWhen(ms) {
  return new Date(ms).toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' });
}

/** Size of a base64 data URL's contents, roughly, in KB. */
export function formatBytes(length) {
  return `${Math.round((length * 3) / 4 / 1024)} KB`;
}

/** "ana, bo" from a list of { id, name } people (reactions and votes). */
export function namesOf(people) {
  return people.map((person) => person.name).join(', ');
}
