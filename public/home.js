import { storage } from './lib/storage.js';
import { MINUTE, formatRemaining } from './lib/format.js';
import { recentRooms, rememberRoom, saveRecentRooms } from './lib/recent-rooms.js';

// serverClock comes from /clock.js, loaded first.

const form = document.getElementById('create-form');
const errorEl = document.getElementById('create-error');
const opensAtInput = document.getElementById('opens-at');
const opensHint = document.getElementById('opens-hint');
const recentSection = document.getElementById('recent');
const recentList = document.getElementById('recent-list');

const WEEK = 7 * 24 * 60 * MINUTE;

/** A datetime-local value (local time, no zone) for a timestamp. */
function toLocalInput(ms) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * MINUTE);
  return d.toISOString().slice(0, 16);
}

function scheduled() {
  return form.querySelector('input[name="starts"]:checked').value === 'later';
}

form.addEventListener('change', (event) => {
  if (event.target.name !== 'starts') return;
  const later = scheduled();
  opensAtInput.hidden = !later;
  opensHint.hidden = !later;
  opensAtInput.required = later;
  if (later) {
    // The picked time is a real moment, so measure "now" by the server's clock.
    const now = serverClock.now();
    opensAtInput.min = toLocalInput(now);
    opensAtInput.max = toLocalInput(now + WEEK);
    // Default to the next whole hour.
    if (!opensAtInput.value) opensAtInput.value = toLocalInput(Math.ceil((now + MINUTE) / (60 * MINUTE)) * 60 * MINUTE);
    opensAtInput.focus();
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorEl.hidden = true;
  let opensAt;
  if (scheduled()) {
    opensAt = new Date(opensAtInput.value).getTime();
    if (!Number.isFinite(opensAt) || opensAt <= serverClock.now()) {
      errorEl.textContent = 'Pick a time in the future, or choose Now.';
      errorEl.hidden = false;
      return;
    }
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = 'Creating room…';
  try {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: document.getElementById('room-name').value,
        lifetimeHours: Number(form.querySelector('input[name="lifetime"]:checked').value),
        passcode: document.getElementById('room-passcode').value,
        opensAt,
      }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Could not create the room.');
    serverClock.sync(body.serverNow);
    // The host key lets this browser end the room early and moderate. Only the creator gets it.
    storage.set(`host:${body.id}`, body.hostKey);
    rememberRoom(body);
    window.location.href = `/r/${body.id}`;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
    button.disabled = false;
    button.textContent = 'Create room';
  }
});

/* ---------- Demo room ---------- */

const demoButton = document.getElementById('try-demo');
const demoError = document.getElementById('demo-error');

demoButton.addEventListener('click', async () => {
  demoError.hidden = true;
  demoButton.disabled = true;
  try {
    const res = await fetch('/api/demo', { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Could not open a demo room.');
    window.location.href = `/r/${body.id}`;
  } catch (err) {
    demoError.textContent = err.message;
    demoError.hidden = false;
    demoButton.disabled = false;
  }
});

/* ---------- Your rooms (kept only in this browser) ---------- */

function status(room, now) {
  if (room.opensAt > now) {
    return `Opens ${new Date(room.opensAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
  }
  return `${formatRemaining(room.expiresAt - now)} left`;
}

function renderRecent(rooms) {
  const now = serverClock.now();
  recentList.replaceChildren(...rooms.map((room) => {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = `/r/${encodeURIComponent(room.id)}`;
    const name = document.createElement('span');
    name.className = 'recent-name';
    name.textContent = room.name;
    const when = document.createElement('span');
    when.className = 'recent-when';
    when.textContent = status(room, now);
    const fuse = document.createElement('span');
    fuse.className = 'recent-fuse';
    const fill = document.createElement('span');
    const open = room.opensAt <= now;
    fill.style.width = open ? `${Math.max(2, Math.min(100, ((room.expiresAt - now) / (room.expiresAt - room.opensAt)) * 100))}%` : '100%';
    if (!open) fuse.classList.add('unlit');
    fuse.append(fill);
    link.append(name, when, fuse);
    li.append(link);
    return li;
  }));
  recentSection.hidden = rooms.length === 0;
}

/** Shows rooms this browser has been in, after checking which are still alive. */
async function loadRecent() {
  // Ask the server about every saved room (at most 8) before dropping any:
  // this device's clock may be off until the first reply corrects it.
  const saved = recentRooms();
  if (!saved.length) return;
  renderRecent(saved.filter((r) => r.expiresAt > serverClock.now()));
  const checked = await Promise.all(saved.map(async (room) => {
    try {
      const sentAt = Date.now();
      const res = await fetch(`/api/rooms/${encodeURIComponent(room.id)}`);
      if (res.status === 404) return null;
      if (!res.ok) return room;
      const info = await res.json();
      serverClock.sync(info.serverNow, sentAt);
      return { ...room, ...info };
    } catch {
      return room; // offline: keep what we know
    }
  }));
  // Rooms the server confirmed are alive; ones we couldn't check are judged by the corrected clock.
  const alive = checked.filter((room) => room && room.expiresAt > serverClock.now());
  saveRecentRooms(alive);
  renderRecent(alive);
}

loadRecent();
