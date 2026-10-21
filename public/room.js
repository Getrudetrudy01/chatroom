'use strict';

const roomId = decodeURIComponent(window.location.pathname.split('/').pop());
const seenKey = `lastSeen:${roomId}`;

const els = {
  title: document.getElementById('room-title'),
  countdown: document.getElementById('room-countdown'),
  here: document.getElementById('room-here'),
  copyLink: document.getElementById('copy-link'),
  messages: document.getElementById('messages'),
  jump: document.getElementById('jump-new'),
  typing: document.getElementById('typing'),
  composer: document.getElementById('composer'),
  input: document.getElementById('message-input'),
  sendButton: document.querySelector('#composer button'),
  memberCount: document.getElementById('member-count'),
  memberList: document.getElementById('member-list'),
  nameDialog: document.getElementById('name-dialog'),
  nameForm: document.getElementById('name-form'),
  nameInput: document.getElementById('name-input'),
  nameError: document.getElementById('name-error'),
  gone: document.getElementById('gone'),
  goneTitle: document.getElementById('gone-title'),
  goneText: document.getElementById('gone-text'),
};

let socket = null;
let room = null;
let me = null;
let lastRenderedId = 0;
let unseenWhileAway = 0;
let newBelow = 0;
const typers = new Map();

// localStorage can throw in private windows or when storage is blocked.
const storage = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* not essential */ }
  },
};

function formatTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatRemaining(ms) {
  const minutes = Math.max(0, Math.ceil(ms / 60000));
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

function isNearBottom() {
  const list = els.messages;
  return list.scrollHeight - list.scrollTop - list.clientHeight < 60;
}

function scrollToBottom() {
  els.messages.scrollTop = els.messages.scrollHeight;
  newBelow = 0;
  updateJumpButton();
}

function updateJumpButton() {
  if (isNearBottom()) newBelow = 0;
  els.jump.hidden = isNearBottom();
  els.jump.textContent = newBelow > 0
    ? `${newBelow} new message${newBelow === 1 ? '' : 's'} ↓`
    : 'Jump to latest ↓';
}

function updateTitle() {
  const base = room ? `${room.name} · Pop-up Chat` : 'Pop-up Chat';
  document.title = unseenWhileAway > 0 ? `(${unseenWhileAway}) ${base}` : base;
}

function markSeen() {
  if (document.visibilityState === 'visible' && lastRenderedId > 0) {
    storage.set(seenKey, String(lastRenderedId));
    unseenWhileAway = 0;
    updateTitle();
  }
}

function showGone(title, text) {
  if (title) els.goneTitle.textContent = title;
  if (text) els.goneText.textContent = text;
  els.nameDialog.hidden = true;
  els.gone.hidden = false;
  els.input.disabled = true;
  els.sendButton.disabled = true;
}

/** Appends text to `parent`, wrapping @mentions in highlight spans. */
function appendWithMentions(parent, text) {
  let mentionsMe = false;
  for (const part of text.split(/(@[A-Za-z0-9_.-]+)/)) {
    if (!part) continue;
    if (/^@[A-Za-z0-9_.-]+$/.test(part)) {
      const span = document.createElement('span');
      span.className = 'mention';
      span.textContent = part;
      if (me && part.slice(1).toLowerCase() === me.toLowerCase()) {
        span.classList.add('me');
        mentionsMe = true;
      }
      parent.appendChild(span);
    } else {
      parent.appendChild(document.createTextNode(part));
    }
  }
  return mentionsMe;
}

function renderMessage(message) {
  const li = document.createElement('li');
  li.className = 'message';
  li.dataset.id = message.id;
  if (message.name === me) li.classList.add('mine');

  const meta = document.createElement('div');
  meta.className = 'meta';
  const author = document.createElement('strong');
  author.textContent = message.name;
  const time = document.createElement('time');
  time.textContent = formatTime(message.time);
  meta.append(author, time);

  const body = document.createElement('p');
  if (appendWithMentions(body, message.text)) li.classList.add('mentions-me');

  li.append(meta, body);
  els.messages.appendChild(li);
  lastRenderedId = Math.max(lastRenderedId, message.id);
}

function renderSystem(text) {
  const li = document.createElement('li');
  li.className = 'system';
  li.textContent = text;
  els.messages.appendChild(li);
}

function renderDivider(count) {
  const li = document.createElement('li');
  li.className = 'divider';
  li.textContent = `${count} new since your last visit`;
  els.messages.appendChild(li);
  return li;
}

function renderHistory(history) {
  const lastSeen = Number(storage.get(seenKey)) || 0;
  const fresh = history.filter((m) => m.id > lastRenderedId);
  const unread = lastSeen > 0 ? fresh.filter((m) => m.id > lastSeen) : [];
  let divider = null;

  for (const message of fresh) {
    if (!divider && unread.length > 0 && message.id === unread[0].id) {
      divider = renderDivider(unread.length);
    }
    renderMessage(message);
  }

  if (divider) {
    // Start reading where you left off; the jump button takes you to the end.
    els.messages.scrollTop = divider.offsetTop - els.messages.offsetTop - 8;
    updateJumpButton();
  } else {
    scrollToBottom();
  }
  markSeen();
}

function renderMembers(members) {
  els.memberCount.textContent = `(${members.length})`;
  els.here.textContent = `· ${members.length} here`;
  els.memberList.replaceChildren(...members.map((name) => {
    const li = document.createElement('li');
    li.textContent = name === me ? `${name} (you)` : name;
    return li;
  }));
}

function renderTyping() {
  const names = [...typers.keys()];
  if (names.length === 0) els.typing.textContent = '';
  else if (names.length === 1) els.typing.textContent = `${names[0]} is typing…`;
  else if (names.length === 2) els.typing.textContent = `${names[0]} and ${names[1]} are typing…`;
  else els.typing.textContent = 'Several people are typing…';
}

function startCountdown() {
  const tick = () => {
    const remaining = room.expiresAt - Date.now();
    if (remaining <= 0) {
      showGone();
      return;
    }
    els.countdown.textContent = `Vanishes in ${formatRemaining(remaining)}`;
    setTimeout(tick, Math.min(remaining, 30 * 1000));
  };
  tick();
}

function join(name) {
  return new Promise((resolve) => {
    socket.emit('join', { roomId, name }, resolve);
  });
}

function connect() {
  socket = io();

  socket.on('connect', async () => {
    // After a reconnect the server has forgotten us, so join again and
    // pick up anything we missed while offline.
    if (!me) return;
    const result = await join(me);
    if (result.error) {
      showGone('Could not rejoin', result.error);
      return;
    }
    renderMembers(result.members);
    renderHistory(result.history);
  });

  socket.on('message', (message) => {
    const stickToBottom = isNearBottom() || message.name === me;
    renderMessage(message);
    if (document.visibilityState !== 'visible') {
      unseenWhileAway += 1;
      updateTitle();
    } else {
      markSeen();
    }
    if (stickToBottom) {
      scrollToBottom();
    } else {
      newBelow += 1;
      updateJumpButton();
    }
  });

  socket.on('system', ({ text }) => {
    const stickToBottom = isNearBottom();
    renderSystem(text);
    if (stickToBottom) scrollToBottom();
  });

  socket.on('members', renderMembers);

  socket.on('typing', ({ name, typing }) => {
    clearTimeout(typers.get(name));
    if (typing) typers.set(name, setTimeout(() => { typers.delete(name); renderTyping(); }, 4000));
    else typers.delete(name);
    renderTyping();
  });

  socket.on('expired', () => showGone());

  socket.on('disconnect', (reason) => {
    // The server only disconnects us itself when the room expires.
    if (reason === 'io server disconnect') showGone();
  });
}

els.nameForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  els.nameError.hidden = true;
  const result = await join(els.nameInput.value.trim());
  if (result.error) {
    els.nameError.textContent = result.error;
    els.nameError.hidden = false;
    return;
  }
  me = result.you;
  room = result.room;
  storage.set('nickname', me);
  els.nameDialog.hidden = true;
  els.title.textContent = room.name;
  updateTitle();
  startCountdown();
  renderMembers(result.members);
  renderHistory(result.history);
  els.input.disabled = false;
  els.sendButton.disabled = false;
  els.input.focus();
});

let typingSentAt = 0;
let typingStopTimer = null;

function stopTyping() {
  clearTimeout(typingStopTimer);
  if (typingSentAt) socket.emit('typing', false);
  typingSentAt = 0;
}

els.input.addEventListener('input', () => {
  if (!els.input.value) return stopTyping();
  if (Date.now() - typingSentAt > 2000) {
    socket.emit('typing', true);
    typingSentAt = Date.now();
  }
  clearTimeout(typingStopTimer);
  typingStopTimer = setTimeout(stopTyping, 3000);
});

els.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = els.input.value.trim();
  if (!text) return;
  socket.emit('message', { text }, (result) => {
    if (result?.error) renderSystem(result.error);
  });
  els.input.value = '';
  stopTyping();
});

els.messages.addEventListener('scroll', updateJumpButton);
els.jump.addEventListener('click', scrollToBottom);
document.addEventListener('visibilitychange', markSeen);

els.copyLink.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(window.location.href);
    els.copyLink.textContent = 'Link copied!';
  } catch {
    els.copyLink.textContent = window.location.href;
  }
  setTimeout(() => { els.copyLink.textContent = 'Copy invite link'; }, 2000);
});

(async function init() {
  const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`);
  if (!res.ok) {
    showGone('Room not found', 'This room never existed or has already vanished, along with its messages.');
    return;
  }
  room = await res.json();
  els.title.textContent = room.name;
  updateTitle();
  connect();
  els.nameInput.value = storage.get('nickname') || '';
  els.nameDialog.hidden = false;
  els.nameInput.focus();
  els.nameInput.select();
})();
