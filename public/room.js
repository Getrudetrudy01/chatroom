'use strict';

const roomId = decodeURIComponent(window.location.pathname.split('/').pop());
const seenKey = `lastSeen:${roomId}`;
const hostKeyName = `host:${roomId}`;

const $ = (id) => document.getElementById(id);
const els = {
  title: $('room-title'),
  countdown: $('room-countdown'),
  here: $('room-here'),
  extend: $('extend'),
  toasts: $('toasts'),
  announce: $('announce'),
  announceUrgent: $('announce-urgent'),
  fuse: document.querySelector('.fuse'),
  fuseFill: $('fuse-fill'),
  invite: $('invite'),
  inviteDialog: $('invite-dialog'),
  inviteQr: $('invite-qr'),
  inviteUrl: $('invite-url'),
  inviteLocked: $('invite-locked'),
  copyLink: $('copy-link'),
  copyLabel: $('copy-label'),
  endRoom: $('end-room'),
  endDialog: $('end-dialog'),
  endConfirm: $('end-confirm'),
  chat: $('chat'),
  messages: $('messages'),
  jump: $('jump-new'),
  typing: $('typing'),
  mutedBanner: $('muted-banner'),
  contextBar: $('context-bar'),
  contextIcon: $('context-icon'),
  contextLabel: $('context-label'),
  contextName: $('context-name'),
  contextText: $('context-text'),
  contextCancel: $('context-cancel'),
  attachment: $('attachment'),
  attachmentThumb: $('attachment-thumb'),
  attachmentSize: $('attachment-size'),
  attachmentRemove: $('attachment-remove'),
  composer: $('composer'),
  mentionList: $('mention-list'),
  attach: $('attach'),
  fileInput: $('file-input'),
  newPoll: $('new-poll'),
  ttl: $('ttl'),
  ttlLabel: $('ttl-label'),
  input: $('message-input'),
  sendButton: document.querySelector('#composer .send'),
  members: $('members-panel'),
  membersBackdrop: $('members-backdrop'),
  membersClose: $('members-close'),
  memberCount: $('member-count'),
  memberList: $('member-list'),
  saveCopy: $('save-copy'),
  nameDialog: $('name-dialog'),
  nameForm: $('name-form'),
  nameInput: $('name-input'),
  nameError: $('name-error'),
  joinRoomName: $('join-room-name'),
  passcodeField: $('passcode-field'),
  passcodeInput: $('passcode-input'),
  waitingDialog: $('waiting-dialog'),
  waitingTitle: $('waiting-title'),
  waitingCountdown: $('waiting-countdown'),
  waitingWhen: $('waiting-when'),
  waitingInvite: $('waiting-invite'),
  pollDialog: $('poll-dialog'),
  pollForm: $('poll-form'),
  pollQuestion: $('poll-question'),
  pollOptions: $('poll-options'),
  pollAddOption: $('poll-add-option'),
  pollError: $('poll-error'),
  renameDialog: $('rename-dialog'),
  renameForm: $('rename-form'),
  renameInput: $('rename-input'),
  renameError: $('rename-error'),
  lightbox: $('lightbox'),
  lightboxImage: $('lightbox-image'),
  gone: $('gone'),
  goneTitle: $('gone-title'),
  goneText: $('gone-text'),
  goneSave: $('gone-save'),
};

// localStorage can throw in private windows or when storage is blocked.
const storage = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* not essential */ }
  },
};

// Identifies this browser so a refresh can take back its own nickname.
const clientId = (() => {
  let id = storage.get('clientId');
  if (!id) {
    id = window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    storage.set('clientId', id);
  }
  return id;
})();

const MINUTE = 60 * 1000;
const GROUP_GAP = 5 * MINUTE;
const URGENT_MS = 10 * MINUTE;
const REACTIONS = ['👍', '😂', '❤️', '🎉', '😮'];
const TTL_CHOICES = [0, 60, 3600];
const MAX_IMAGE_LENGTH = 2_000_000;
const MAX_IMAGE_SIDE = 1600;
const ICONS = {
  reply: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 6 6v5',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4',
  delete: 'M5 7h14M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3',
};

// Burn-down warnings, most urgent first. Each shows once per fuse length.
const WARNINGS = [
  { minutes: 1, tone: 'urgent', title: 'Less than a minute left', text: 'This room and every message in it are about to vanish.' },
  { minutes: 10, tone: 'urgent', title: '10 minutes left', text: 'Wrap up, add an hour, or save a copy of the chat.' },
  { minutes: 60, tone: 'warn', title: '1 hour left', text: 'This room burns out in an hour.' },
];

let socket = null;
let room = null;
let me = null;
let myMemberId = null;
let isHost = false;
let muted = false;
let members = [];
let passcode = '';
let context = null; // { mode: 'reply' | 'edit', id }
let closing = false;
let audio = null;
let ttl = 0;
let pendingImage = null;
let lastRenderedId = 0;
let unseenWhileAway = 0;
let newBelow = 0;
let warned = new Set();
let countdownTimer = null;
let waitingTimer = null;
let offlineToast = null;
const typers = new Map();
const messageLog = new Map(); // id -> message, in the order shown
const expiryTimers = new Map();

/* ---------- Formatting and small helpers ---------- */

function formatTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatRemaining(ms) {
  const minutes = Math.max(0, Math.ceil(ms / MINUTE));
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

/** Countdown with seconds once it's close, for the "opens in" screen. */
function formatUntil(ms) {
  if (ms >= 60 * MINUTE) return formatRemaining(ms);
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

function formatWhen(ms) {
  return new Date(ms).toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' });
}

function formatBytes(length) {
  return `${Math.round((length * 3) / 4 / 1024)} KB`;
}

/** A stable hue per nickname so people keep their colour across visits. */
function hueFor(name) {
  let hash = 0;
  for (const ch of name.toLowerCase()) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return hash % 360;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderAvatar(name) {
  const avatar = el('span', 'avatar', name.charAt(0).toUpperCase());
  avatar.style.setProperty('--hue', hueFor(name));
  avatar.setAttribute('aria-hidden', 'true');
  return avatar;
}

function icon(path, size = 16) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', path);
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '2');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  svg.append(p);
  return svg;
}

function findLi(id) {
  return els.messages.querySelector(`.message[data-id="${id}"]`);
}

/* ---------- Scrolling, title, toasts ---------- */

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
  let base = room ? `${room.name} · Pop-up Chat` : 'Pop-up Chat';
  const remaining = room ? room.expiresAt - serverClock.now() : Infinity;
  if (me && remaining > 0 && remaining < URGENT_MS) base = `🔥 ${formatRemaining(remaining)} left · ${base}`;
  document.title = unseenWhileAway > 0 ? `(${unseenWhileAway}) ${base}` : base;
}

/**
 * Shows a toast. Urgent toasts stay until dismissed; the rest fade after a
 * few seconds. Each action button also dismisses the toast. Returns a
 * function that dismisses it.
 */
function showToast({ title, text, tone = 'info', actions = [], sticky = tone === 'urgent' }) {
  const toast = el('div', `toast ${tone}`);
  // Read out through the announcement regions; urgent ones interrupt.
  announce(text ? `${title}. ${text}` : title, { urgent: tone === 'urgent' });
  const mark = el('span', 'toast-icon');
  mark.setAttribute('aria-hidden', 'true');

  const body = el('div', 'toast-body');
  body.append(el('strong', '', title));
  if (text) body.append(el('p', '', text));

  const dismiss = () => {
    toast.classList.add('leaving');
    setTimeout(() => toast.remove(), 200);
  };

  if (actions.length) {
    const row = el('div', 'toast-actions');
    actions.forEach((action, i) => {
      const button = el('button', i === 0 ? 'toast-action' : 'toast-action quiet', action.label);
      button.type = 'button';
      button.addEventListener('click', () => { action.onClick(); dismiss(); });
      row.append(button);
    });
    body.append(row);
  }

  const close = el('button', 'toast-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss');
  close.addEventListener('click', dismiss);

  toast.append(mark, body, close);
  els.toasts.prepend(toast);
  while (els.toasts.children.length > 3) els.toasts.lastElementChild.remove();
  if (!sticky) setTimeout(dismiss, 7000);
  return dismiss;
}

function toastError(title, text) {
  showToast({ title, text });
}

/* ---------- The fuse ---------- */

function canExtend() {
  return Boolean(me && room && !muted && room.expiresAt < room.maxExpiresAt);
}

function extendRoom() {
  socket.emit('extend', null, (result) => {
    if (result?.error) toastError('Could not add time', result.error);
  });
}

function checkWarnings(remaining) {
  // Pick the most urgent threshold we're inside; skip it if already shown.
  const due = WARNINGS.find((w) => remaining <= w.minutes * MINUTE);
  if (!due || warned.has(due.minutes)) return;
  for (const w of WARNINGS) if (w.minutes >= due.minutes) warned.add(w.minutes);
  const actions = [];
  if (canExtend()) actions.push({ label: 'Add an hour', onClick: extendRoom });
  if (due.minutes <= 10 && messageLog.size) actions.push({ label: 'Save a copy', onClick: saveTranscript });
  showToast({ ...due, actions });
}

function startCountdown() {
  clearTimeout(countdownTimer);
  const tick = () => {
    const remaining = room.expiresAt - serverClock.now();
    if (remaining <= 0) {
      showGone();
      return;
    }
    checkWarnings(remaining);
    updateTitle();
    els.extend.hidden = !canExtend();
    const fraction = remaining / (room.expiresAt - room.opensAt);
    const percent = Math.round(Math.min(1, fraction) * 100);
    els.fuseFill.style.width = `${percent}%`;
    els.fuse.setAttribute('aria-valuenow', percent);
    const urgent = remaining < URGENT_MS;
    els.fuse.classList.toggle('urgent', urgent);
    els.countdown.classList.toggle('urgent', urgent);
    els.countdown.textContent = `${formatRemaining(remaining)} left`;
    countdownTimer = setTimeout(tick, Math.min(remaining, (urgent ? 5 : 30) * 1000));
  };
  tick();
}

/* ---------- Alerts for mentions and replies ---------- */

/** A soft two-note ping, made on the fly so there's no sound file to load. */
function playPing() {
  if (!audio) return;
  const now = audio.currentTime;
  for (const [i, freq] of [880, 1320].entries()) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, now + i * 0.12);
    gain.gain.linearRampToValueAtTime(0.15, now + i * 0.12 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.12 + 0.3);
    osc.connect(gain).connect(audio.destination);
    osc.start(now + i * 0.12);
    osc.stop(now + i * 0.12 + 0.32);
  }
}

const canNotify = 'Notification' in window && window.isSecureContext;

/** Pings, and shows a desktop notification, when you're wanted while away. */
function alertIfForMe(message, li) {
  if (isMine(message) || document.visibilityState === 'visible') return;
  const mentioned = li.classList.contains('mentions-me');
  const repliedTo = message.replyTo?.name === me;
  if (!mentioned && !repliedTo) return;
  playPing();
  if (canNotify && Notification.permission === 'granted') {
    const note = new Notification(repliedTo && !mentioned ? `${message.name} replied to you` : `${message.name} mentioned you`, {
      body: message.text || (message.imageUrl ? 'Sent a photo' : ''),
      tag: `room:${roomId}`,
    });
    note.onclick = () => { window.focus(); note.close(); };
  }
}

function offerNotifications() {
  if (!canNotify || Notification.permission !== 'default' || storage.get('notifyAsked')) return;
  storage.set('notifyAsked', '1');
  showToast({
    title: 'Get notified when someone @mentions you',
    text: 'Only while this tab is in the background.',
    actions: [{ label: 'Turn on', onClick: () => Notification.requestPermission() }],
  });
}

/** Touch screens have no hover, so say once that tapping a message shows its actions. */
function offerTouchTip() {
  if (enterSends() || storage.get('tapTipShown')) return;
  storage.set('tapTipShown', '1');
  showToast({ title: 'Tip: tap a message', text: 'Tap any message to reply to it, react, or edit your own.' });
}

/* ---------- Dialogs ---------- */

/** Dialogs people can close themselves (close button, backdrop, Escape). */
const dialogs = () => [els.inviteDialog, els.endDialog, els.pollDialog, els.renameDialog, els.lightbox];

// Open dialogs, innermost last, each with what had focus before it opened.
const openLayers = [];
const ANNOUNCERS = new Set(['announce', 'announce-urgent']);

/**
 * Only the top dialog can be reached: everything else on the page is made
 * inert, so Tab can't wander behind it and screen readers don't read it.
 * The announcement regions stay live so they're still heard.
 */
function updateInert() {
  const top = openLayers.at(-1)?.dialog;
  for (const child of document.body.children) {
    if (child.tagName === 'SCRIPT' || ANNOUNCERS.has(child.id)) continue;
    child.inert = Boolean(top) && child !== top;
  }
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const isVisible = (node) => node && !node.closest('[hidden]');

/** Shows a dialog on top of anything already open, and moves focus into it. */
function openDialog(dialog, focusTarget = dialog.querySelector('[data-close]')) {
  if (!openLayers.some((layer) => layer.dialog === dialog)) {
    openLayers.push({ dialog, returnTo: document.activeElement });
  }
  dialog.hidden = false;
  updateInert();
  const target = isVisible(focusTarget) ? focusTarget : [...dialog.querySelectorAll(FOCUSABLE)].find(isVisible);
  target?.focus();
}

/**
 * Hides a dialog and gives focus back to whatever had it before the dialog
 * opened, if that's still there, or else to the message box.
 */
function closeDialog(dialog, { restoreFocus = true } = {}) {
  dialog.hidden = true;
  const index = openLayers.findIndex((layer) => layer.dialog === dialog);
  if (index === -1) return;
  const [{ returnTo }] = openLayers.splice(index, 1);
  updateInert();
  if (!restoreFocus) return;
  if (returnTo?.isConnected && isVisible(returnTo) && !returnTo.disabled && !returnTo.closest('[inert]')) {
    returnTo.focus();
  } else if (openLayers.length) {
    [...openLayers.at(-1).dialog.querySelectorAll(FOCUSABLE)].find(isVisible)?.focus();
  } else if (!els.input.disabled) {
    els.input.focus();
  }
}

function closeAllDialogs() {
  for (const { dialog } of [...openLayers]) closeDialog(dialog, { restoreFocus: false });
}

/* ---------- Screen reader announcements ---------- */

/**
 * Reads a short line out to screen readers. Only new messages and room
 * events go through here; reaction counts, poll tallies and typing are left
 * on the page without being announced, so they don't drown out the chat.
 */
function announce(text, { urgent = false } = {}) {
  if (!text) return;
  const region = urgent ? els.announceUrgent : els.announce;
  region.append(el('p', '', text));
  while (region.children.length > 5) region.firstElementChild.remove();
}

/** How a new message is read out. */
function spokenMessage(message) {
  if (message.poll) return `${message.name} started a poll: ${message.poll.question}`;
  const who = message.replyTo ? `${message.name}, replying to ${message.replyTo.name}` : message.name;
  if (message.imageUrl) return `${who} sent a photo${message.text ? `: ${message.text}` : ''}`;
  return `${who}: ${message.text}`;
}

function showGone(title, text) {
  if (title) els.goneTitle.textContent = title;
  if (text) els.goneText.textContent = text;
  closing = true;
  clearTimeout(countdownTimer);
  clearInterval(waitingTimer);
  closeAllDialogs();
  for (const dialog of [els.nameDialog, els.waitingDialog, ...dialogs()]) dialog.hidden = true;
  els.endRoom.hidden = true;
  els.goneSave.hidden = messageLog.size === 0;
  openDialog(els.gone, els.goneSave.hidden ? els.gone.querySelector('a') : els.goneSave);
  forgetRecentRoom();
  updateComposer();
}

/* ---------- Recent rooms (this browser only) ---------- */

function recentRooms() {
  try { return JSON.parse(storage.get('recentRooms')) || []; } catch { return []; }
}

function rememberRoom() {
  if (!room) return;
  const entry = { id: room.id, name: room.name, opensAt: room.opensAt, expiresAt: room.expiresAt };
  const list = [entry, ...recentRooms().filter((r) => r.id !== room.id)].slice(0, 8);
  storage.set('recentRooms', JSON.stringify(list));
}

function forgetRecentRoom() {
  storage.set('recentRooms', JSON.stringify(recentRooms().filter((r) => r.id !== roomId)));
}

/* ---------- Composer state ---------- */

/** Fits the message box to its text, up to the CSS max-height (then it scrolls). */
function resizeInput() {
  els.input.style.height = 'auto';
  els.input.style.height = `${els.input.scrollHeight}px`;
}

/** Replaces the message box's text and refits it. */
function setInputText(text) {
  els.input.value = text;
  resizeInput();
}

/**
 * On touch screens there's no Shift+Enter, so Enter adds a line and the send
 * button sends. With a keyboard, Enter sends and Shift+Enter adds a line.
 */
const enterSends = () => !window.matchMedia('(pointer: coarse)').matches;

function updateComposer() {
  const enabled = Boolean(me) && !muted && !closing;
  for (const control of [els.input, els.sendButton, els.attach, els.newPoll, els.ttl]) control.disabled = !enabled;
  els.mutedBanner.hidden = !muted || closing;
  const narrow = window.matchMedia('(max-width: 480px)').matches;
  const vanishes = ttl === 60 ? '1 minute' : '1 hour';
  if (muted) els.input.placeholder = 'The host has muted you';
  // While the timer is on, say so where people type, not only on the small button.
  else if (ttl) els.input.placeholder = narrow ? `Disappears after ${vanishes}` : `Message · disappears after ${vanishes}`;
  else els.input.placeholder = narrow ? 'Message' : 'Message · @name to mention';
  els.composer.classList.toggle('ephemeral', ttl > 0 && enabled);
  $('composer-hint').textContent = enterSends()
    ? 'Enter sends. Shift+Enter adds a new line.'
    : 'Use the send button to send. Enter adds a new line.';
}

function setMuted(value) {
  muted = value;
  if (muted) {
    clearContext();
    clearAttachment();
  }
  updateComposer();
  els.extend.hidden = !canExtend();
}

function excerptOf(message) {
  if (message.poll) return `📊 ${message.poll.question}`;
  if (message.imageUrl || message.imageRemoved) return `📷 ${message.text || 'Photo'}`;
  return message.text;
}

function setContext(mode, li) {
  const message = messageLog.get(Number(li.dataset.id));
  if (!message) return;
  context = { mode, id: message.id };
  els.contextIcon.setAttribute('d', ICONS[mode]);
  els.contextLabel.textContent = mode === 'edit' ? 'Editing your message' : 'Replying to';
  els.contextName.textContent = mode === 'edit' ? '' : message.name;
  els.contextText.textContent = excerptOf(message);
  els.contextBar.classList.toggle('editing', mode === 'edit');
  els.contextBar.hidden = false;
  if (mode === 'edit') {
    setInputText(message.text);
    clearAttachment();
  }
  els.input.focus();
}

function clearContext() {
  if (context?.mode === 'edit') setInputText('');
  context = null;
  els.contextBar.hidden = true;
}

function setTtl(next) {
  ttl = next;
  els.ttlLabel.textContent = ttl === 0 ? '' : ttl === 60 ? '1m' : '1h';
  els.ttl.classList.toggle('on', ttl > 0);
  els.ttl.setAttribute('aria-label', `Disappearing messages: ${ttl === 0 ? 'off' : ttl === 60 ? 'after 1 minute' : 'after 1 hour'}`);
  updateComposer();
}

/* ---------- Messages ---------- */

function isMine(message) {
  return myMemberId && message.by ? message.by === myMemberId : message.name === me;
}

/** Appends text to `parent`, wrapping @mentions in highlight spans. */
function appendWithMentions(parent, text) {
  let mentionsMe = false;
  for (const part of text.split(/(@[A-Za-z0-9_.-]+)/)) {
    if (!part) continue;
    if (/^@[A-Za-z0-9_.-]+$/.test(part)) {
      const [name, rest] = splitMention(part.slice(1));
      const span = el('span', 'mention', `@${name}`);
      if (me && name.toLowerCase() === me.toLowerCase()) {
        span.classList.add('me');
        mentionsMe = true;
      }
      parent.appendChild(span);
      if (rest) parent.appendChild(document.createTextNode(rest));
    } else {
      parent.appendChild(document.createTextNode(part));
    }
  }
  return mentionsMe;
}

/**
 * Nicknames may contain dots and dashes, so "@jonah." could be the name
 * "jonah." or "jonah" at the end of a sentence. Keep the trailing dots and
 * dashes only when that full name is someone here; otherwise they're
 * punctuation. Returns [name, trailing punctuation].
 */
function splitMention(token) {
  const known = (name) => [me, ...members.map((m) => m.name)].some((n) => n && n.toLowerCase() === name.toLowerCase());
  const trimmed = token.replace(/[.-]+$/, '');
  if (!trimmed || trimmed === token || known(token)) return [token, ''];
  return [trimmed, token.slice(trimmed.length)];
}

/** Fills the bubble: photo, text or poll, plus the "edited" mark and message fuse. */
function renderBubble(li, message) {
  const bubble = li.querySelector('.bubble');
  bubble.replaceChildren();
  bubble.classList.toggle('poll-card', Boolean(message.poll));
  bubble.classList.toggle('has-photo', Boolean(message.imageUrl));

  if (message.poll) {
    renderPoll(bubble, message);
  } else {
    if (message.imageUrl) {
      const img = el('img', 'photo');
      img.src = message.imageUrl;
      img.alt = message.text ? `Photo: ${message.text}` : `Photo from ${message.name}`;
      img.loading = 'lazy';
      bubble.append(img);
    } else if (message.imageRemoved) {
      bubble.append(el('span', 'photo-removed', 'Photo removed to free up space'));
    }
    if (message.text) {
      const text = el('span', 'text');
      li.classList.toggle('mentions-me', appendWithMentions(text, message.text));
      bubble.append(text);
    }
    if (message.editedAt) bubble.append(el('span', 'edited', 'edited'));
  }

  if (message.expiresAt) {
    // A tiny fuse on the bubble itself, burning down to when it disappears.
    const fuse = el('span', 'msg-fuse');
    const fill = el('span');
    fill.style.animationDuration = `${message.expiresAt - message.time}ms`;
    fill.style.animationDelay = `${-(serverClock.now() - message.time)}ms`;
    fuse.title = `Disappears at ${formatTime(message.expiresAt)}`;
    fuse.append(fill);
    bubble.append(fuse);
  }
}

/** Whether a list of { id, name } people includes you. People are matched by id, not nickname. */
function includesMe(people) {
  return Boolean(myMemberId) && people.some((person) => person.id === myMemberId);
}

const namesOf = (people) => people.map((person) => person.name).join(', ');

function renderPoll(bubble, message) {
  const { question, options } = message.poll;
  const total = options.reduce((sum, o) => sum + o.votes.length, 0);
  const voted = options.some((o) => includesMe(o.votes));
  const head = el('div', 'poll-head');
  head.append(icon('M5 20V10M12 20V4M19 20v-7'), el('strong', '', question));
  const list = el('div', 'poll-list');
  options.forEach((option, index) => {
    const chosen = includesMe(option.votes);
    const share = total ? Math.round((option.votes.length / total) * 100) : 0;
    const button = el('button', `poll-option${chosen ? ' chosen' : ''}`);
    button.type = 'button';
    button.dataset.option = index;
    button.style.setProperty('--share', `${share}%`);
    button.title = option.votes.length ? namesOf(option.votes) : 'No votes yet';
    button.setAttribute('aria-pressed', String(chosen));
    button.setAttribute('aria-label', `${option.text}: ${option.votes.length} vote${option.votes.length === 1 ? '' : 's'}${chosen ? ', your vote' : ''}`);
    button.append(el('span', 'poll-label', option.text), el('span', 'poll-count', String(option.votes.length)));
    list.append(button);
  });
  const foot = `${total} vote${total === 1 ? '' : 's'} · ${voted ? 'tap your choice again to take it back' : 'tap to vote'}`;
  bubble.append(head, list, el('p', 'poll-foot', foot));
}

function renderPreview(li, preview) {
  li.querySelector('.link-card')?.remove();
  if (!preview) return;
  const card = el('a', 'link-card');
  card.href = preview.url;
  card.target = '_blank';
  card.rel = 'noopener noreferrer nofollow';
  if (preview.image) {
    const img = el('img');
    img.src = preview.image;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove());
    card.append(img);
  }
  const text = el('span', 'link-text');
  text.append(el('span', 'link-site', preview.site), el('strong', 'link-title', preview.title));
  if (preview.description) text.append(el('span', 'link-desc', preview.description));
  card.append(text);
  li.querySelector('.reactions').before(card);
}

function renderReactions(li, reactions = {}) {
  li.querySelector('.reactions').replaceChildren(...Object.entries(reactions).map(([emoji, people]) => {
    const chip = el('button', `reaction${includesMe(people) ? ' by-me' : ''}`, `${emoji} ${people.length}`);
    chip.type = 'button';
    chip.dataset.emoji = emoji;
    chip.title = namesOf(people);
    chip.setAttribute('aria-label', `${emoji} ${people.length}: ${namesOf(people)}`);
    return chip;
  }));
}

function actionButton(kind, label) {
  const button = el('button');
  button.type = 'button';
  button.dataset[kind] = '';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(icon(ICONS[kind]));
  return button;
}

function buildActions(message) {
  const bar = el('div', 'react-bar');
  bar.append(actionButton('reply', 'Reply'));
  for (const emoji of REACTIONS) {
    const button = el('button', '', emoji);
    button.type = 'button';
    button.dataset.emoji = emoji;
    button.setAttribute('aria-label', `React with ${emoji}`);
    bar.append(button);
  }
  const mine = isMine(message);
  if (mine && !message.poll) bar.append(actionButton('edit', 'Edit'));
  if (mine || isHost) bar.append(actionButton('delete', mine ? 'Delete' : 'Delete as host'));
  return bar;
}

/** Recomputes whether a message continues the block above it. */
function regroup(li) {
  if (!li?.classList.contains('message')) return;
  const prev = li.previousElementSibling;
  const continues = prev?.classList.contains('message') && prev.dataset.name === li.dataset.name
    && Number(li.dataset.time) - Number(prev.dataset.time) < GROUP_GAP;
  li.classList.toggle('cont', Boolean(continues));
}

function renderMessage(message) {
  messageLog.set(message.id, message);
  const li = el('li', 'message');
  li.dataset.id = message.id;
  li.dataset.name = message.name;
  li.dataset.time = message.time;
  if (isMine(message)) li.classList.add('mine');

  const meta = el('div', 'meta');
  const time = el('time', '', formatTime(message.time));
  time.dateTime = new Date(message.time).toISOString();
  meta.append(el('strong', '', message.name), time);

  const column = el('div', 'column');
  column.append(meta);
  if (message.replyTo) {
    const quote = el('button', 'quote');
    quote.type = 'button';
    quote.dataset.jump = message.replyTo.id;
    if (message.replyTo.name === me) li.classList.add('replies-to-me');
    quote.append(el('strong', '', message.replyTo.name), el('span', '', message.replyTo.text));
    column.append(quote);
  }

  const row = el('div', 'bubble-row');
  row.append(el('div', 'bubble'), buildActions(message));
  column.append(row, el('div', 'reactions'));
  li.append(renderAvatar(message.name), column);

  renderBubble(li, message);
  renderReactions(li, message.reactions);
  renderPreview(li, message.preview);
  els.messages.appendChild(li);
  regroup(li);
  scheduleExpiry(message);
  lastRenderedId = Math.max(lastRenderedId, message.id);
  return li;
}

/** Removes a disappearing message locally at its time, even between server sweeps. */
function scheduleExpiry(message) {
  if (!message.expiresAt || expiryTimers.has(message.id)) return;
  const delay = message.expiresAt - serverClock.now();
  expiryTimers.set(message.id, setTimeout(() => removeMessages([message.id]), Math.max(0, delay)));
}

function removeMessages(ids) {
  for (const id of ids) {
    clearTimeout(expiryTimers.get(id));
    expiryTimers.delete(id);
    messageLog.delete(id);
    if (context?.id === id) clearContext();
    const li = findLi(id);
    if (!li) continue;
    li.classList.add('vanishing');
    setTimeout(() => {
      const next = li.nextElementSibling;
      li.remove();
      regroup(next);
    }, 250);
  }
}

function renderSystem(text) {
  els.messages.appendChild(el('li', 'system', text));
}

function renderDivider(count) {
  const li = el('li', 'divider', `${count} new since your last visit`);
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

/** After a reconnect: catch up on edits, reactions, votes and deletions for messages already shown. */
function syncHistory(history) {
  const byId = new Map(history.map((m) => [m.id, m]));
  removeMessages([...messageLog.keys()].filter((id) => !byId.has(id)));
  for (const message of history) {
    const li = findLi(message.id);
    if (!li) continue;
    messageLog.set(message.id, message);
    renderBubble(li, message);
    renderReactions(li, message.reactions);
    renderPreview(li, message.preview);
  }
}

function markSeen() {
  if (document.visibilityState === 'visible' && lastRenderedId > 0) {
    storage.set(seenKey, String(lastRenderedId));
    unseenWhileAway = 0;
    updateTitle();
  }
}

function jumpToMessage(id) {
  const target = findLi(id);
  if (!target) {
    toastError('That message is gone', 'It was deleted, disappeared, or is older than the latest 200.');
    return;
  }
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  target.classList.remove('flash');
  void target.offsetWidth; // restart the animation
  target.classList.add('flash');
}

/* ---------- Members ---------- */

function renderMembers(list) {
  members = list;
  els.memberCount.textContent = list.length;
  const away = list.filter((m) => m.away).length;
  els.here.replaceChildren(`${list.length} here`);
  if (away) els.here.append(el('span', 'away-count', ` · ${away} away`));
  els.here.hidden = false;
  const meNow = list.find((m) => m.name === me);
  if (meNow && meNow.muted !== muted) setMuted(meNow.muted);

  els.memberList.replaceChildren(...list.map((person) => {
    const li = el('li', person.away ? 'away' : '');
    li.dataset.name = person.name;
    li.append(renderAvatar(person.name), el('span', 'member-name', person.name));
    if (person.away) li.append(el('span', 'tag', 'away'));
    if (person.muted) li.append(el('span', 'tag muted-tag', 'muted'));
    if (person.name === me) {
      li.append(el('span', 'tag', 'you'));
      const change = el('button', 'member-action icon-only');
      change.type = 'button';
      change.dataset.rename = '';
      change.title = 'Change your nickname';
      change.setAttribute('aria-label', 'Change your nickname');
      change.append(icon(ICONS.edit, 14));
      li.append(change);
    } else if (isHost) {
      const actions = el('span', 'host-actions');
      const mute = el('button', 'member-action', person.muted ? 'Unmute' : 'Mute');
      mute.type = 'button';
      mute.dataset.moderate = person.muted ? 'unmute' : 'mute';
      mute.setAttribute('aria-label', `${person.muted ? 'Unmute' : 'Mute'} ${person.name}`);
      const remove = el('button', 'member-action danger-text', 'Remove');
      remove.type = 'button';
      remove.dataset.moderate = 'remove';
      remove.setAttribute('aria-label', `Remove ${person.name} from the room`);
      actions.append(mute, remove);
      li.append(actions);
    }
    return li;
  }));
}

function toggleMembersPanel(open) {
  document.body.classList.toggle('members-open', open);
  els.membersBackdrop.hidden = !open;
  els.here.setAttribute('aria-expanded', String(open));
  if (open) els.membersClose.focus();
  else if (document.activeElement === els.membersClose || els.members.contains(document.activeElement)) els.here.focus();
}

function renderTyping() {
  const names = [...typers.keys()];
  els.typing.classList.toggle('active', names.length > 0);
  if (names.length === 0) els.typing.textContent = '';
  else if (names.length === 1) els.typing.textContent = `${names[0]} is typing…`;
  else if (names.length === 2) els.typing.textContent = `${names[0]} and ${names[1]} are typing…`;
  else els.typing.textContent = 'Several people are typing…';
}

/* ---------- Saving a copy ---------- */

function transcript() {
  const lines = [`${room.name} · Pop-up Chat`, `Saved ${new Date().toLocaleString()}`, ''];
  for (const m of messageLog.values()) {
    const reply = m.replyTo ? ` (replying to ${m.replyTo.name})` : '';
    let body = m.text || '';
    if (m.imageUrl || m.imageRemoved) body = `[photo]${body ? ` ${body}` : ''}`;
    if (m.poll) {
      const results = m.poll.options.map((o) => `\n    - ${o.text}: ${o.votes.length}${o.votes.length ? ` (${namesOf(o.votes)})` : ''}`);
      body = `Poll: ${m.poll.question}${results.join('')}`;
    }
    // Indent the extra lines of a multi-line message so they sit under it.
    body = body.replace(/\n(?! {4}-)/g, '\n    ');
    lines.push(`[${formatTime(m.time)}] ${m.name}${reply}: ${body}${m.editedAt ? ' (edited)' : ''}`);
  }
  return `${lines.join('\n')}\n`;
}

function saveTranscript() {
  if (!room || messageLog.size === 0) {
    toastError('Nothing to save yet', 'Once there are messages, you can save a copy here.');
    return;
  }
  const slug = room.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'chat';
  const url = URL.createObjectURL(new Blob([transcript()], { type: 'text/plain;charset=utf-8' }));
  const link = el('a');
  link.href = url;
  link.download = `${slug}-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- Photos ---------- */

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.readAsDataURL(file);
  });
}

/** Shrinks a photo so it's quick to send. Small GIFs stay as they are to keep their animation. */
async function prepareImage(file) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('Choose a PNG, JPEG, WebP or GIF image.');
  if (file.type === 'image/gif') {
    const url = await readAsDataUrl(file);
    if (url.length > MAX_IMAGE_LENGTH) throw new Error('That GIF is too big. Keep it under about 1.4 MB.');
    return url;
  }
  const bitmap = await createImageBitmap(file);
  let scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  for (let attempt = 0; attempt < 6; attempt++) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let url = canvas.toDataURL('image/webp', 0.82);
    if (!url.startsWith('data:image/webp')) {
      // No WebP encoder (older Safari): JPEG on white, since JPEG has no transparency.
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      url = canvas.toDataURL('image/jpeg', 0.82);
    }
    if (url.length <= MAX_IMAGE_LENGTH) return url;
    scale *= 0.75;
  }
  throw new Error('That image is too large to share.');
}

async function attachImage(file) {
  if (!file || els.attach.disabled) return;
  try {
    pendingImage = await prepareImage(file);
  } catch (err) {
    toastError('Photo not added', err.message);
    return;
  }
  if (context?.mode === 'edit') clearContext();
  els.attachmentThumb.src = pendingImage;
  els.attachmentSize.textContent = ` · ${formatBytes(pendingImage.length)}`;
  els.attachment.hidden = false;
  els.input.focus();
}

function clearAttachment() {
  pendingImage = null;
  els.attachment.hidden = true;
  els.attachmentThumb.removeAttribute('src');
  els.fileInput.value = '';
}

/* ---------- @mention autocomplete ---------- */

let mentionMatches = [];
let mentionIndex = 0;

/** The `@partial` right before the caret, if the caret is in one. */
function mentionQuery() {
  const before = els.input.value.slice(0, els.input.selectionStart);
  const match = before.match(/(?:^|\s)@([A-Za-z0-9_.-]*)$/);
  return match ? match[1] : null;
}

function closeMentions() {
  mentionMatches = [];
  els.mentionList.hidden = true;
  els.input.removeAttribute('aria-activedescendant');
}

function updateMentions() {
  const query = mentionQuery();
  if (query === null) return closeMentions();
  const lower = query.toLowerCase();
  mentionMatches = members.map((m) => m.name)
    .filter((name) => name !== me && name.toLowerCase().startsWith(lower)).slice(0, 6);
  if (mentionMatches.length === 0) return closeMentions();
  mentionIndex = Math.min(mentionIndex, mentionMatches.length - 1);
  els.mentionList.replaceChildren(...mentionMatches.map((name, i) => {
    const li = el('li');
    li.id = `mention-${i}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(i === mentionIndex));
    li.dataset.name = name;
    li.append(renderAvatar(name), el('span', '', name));
    return li;
  }));
  els.mentionList.hidden = false;
  els.input.setAttribute('aria-activedescendant', `mention-${mentionIndex}`);
}

function pickMention(name) {
  const caret = els.input.selectionStart;
  const before = els.input.value.slice(0, caret).replace(/@[A-Za-z0-9_.-]*$/, `@${name} `);
  setInputText(before + els.input.value.slice(caret));
  els.input.setSelectionRange(before.length, before.length);
  closeMentions();
  els.input.focus();
}

/* ---------- Connection ---------- */

function join(name) {
  return new Promise((resolve) => {
    const sentAt = Date.now();
    socket.emit('join', { roomId, name, passcode, clientId, hostKey: storage.get(hostKeyName) || undefined }, (result) => {
      serverClock.sync(result.room?.serverNow, sentAt);
      resolve(result);
    });
  });
}

/** Everything that happens once the server has let us in. */
function enterRoom(result) {
  me = result.you;
  myMemberId = result.memberId;
  isHost = result.host;
  room = result.room;
  muted = result.muted;
  storage.set('nickname', me);
  closeDialog(els.nameDialog, { restoreFocus: false });
  els.endRoom.hidden = !isHost;
  els.title.textContent = room.name;
  rememberRoom();
  updateTitle();
  startCountdown();
  renderMembers(result.members);
  updateComposer();
  if (document.visibilityState !== 'visible') socket.emit('presence', { away: true });
}

function connect() {
  socket = io();

  socket.on('connect', async () => {
    offlineToast?.();
    offlineToast = null;
    // After a reconnect (or a server restart) the server has forgotten us,
    // so join again and pick up anything we missed.
    if (!me || closing) return;
    const result = await join(me);
    if (result.error) {
      showGone('Could not rejoin', result.banned ? 'The host removed you from this room.' : result.error);
      return;
    }
    enterRoom(result);
    syncHistory(result.history);
    renderHistory(result.history);
  });

  socket.on('disconnect', (reason) => {
    if (closing) return;
    // The server disconnects us itself only when the room expires or ends.
    if (reason === 'io server disconnect') {
      showGone();
      return;
    }
    if (me && !offlineToast) {
      offlineToast = showToast({ title: 'Connection lost', text: 'Reconnecting… messages will catch up.', tone: 'warn', sticky: true });
    }
  });

  socket.on('message', (message) => {
    if (!isMine(message)) announce(spokenMessage(message));
    const stickToBottom = isNearBottom() || isMine(message);
    alertIfForMe(message, renderMessage(message));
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

  socket.on('edited', ({ id, text, editedAt }) => {
    const message = messageLog.get(id);
    const li = findLi(id);
    if (!message || !li) return;
    Object.assign(message, { text, editedAt });
    delete message.preview;
    renderBubble(li, message);
    renderPreview(li, null);
  });

  socket.on('removed', ({ ids }) => removeMessages(ids));

  socket.on('poll', ({ id, poll }) => {
    const message = messageLog.get(id);
    const li = findLi(id);
    if (!message || !li) return;
    message.poll = poll;
    renderBubble(li, message);
  });

  socket.on('preview', ({ id, preview }) => {
    const message = messageLog.get(id);
    const li = findLi(id);
    if (!message || !li) return;
    const stick = isNearBottom();
    message.preview = preview;
    renderPreview(li, preview);
    if (stick) scrollToBottom();
  });

  socket.on('reactions', ({ id, reactions }) => {
    const message = messageLog.get(id);
    const li = findLi(id);
    if (message) message.reactions = reactions;
    if (li) renderReactions(li, reactions);
  });

  socket.on('system', ({ text }) => {
    announce(text);
    const stickToBottom = isNearBottom();
    renderSystem(text);
    if (stickToBottom) scrollToBottom();
  });

  socket.on('members', renderMembers);

  socket.on('room', (info) => {
    const added = info.expiresAt > room.expiresAt;
    serverClock.sync(info.serverNow);
    room = info;
    rememberRoom();
    // Re-arm any warnings the new fuse length has moved us back out of.
    const remaining = room.expiresAt - serverClock.now();
    warned = new Set([...warned].filter((minutes) => remaining <= minutes * MINUTE));
    startCountdown();
    if (added) showToast({ title: 'An hour was added', text: `${formatRemaining(remaining)} left on the fuse.` });
  });

  socket.on('typing', ({ name, typing }) => {
    clearTimeout(typers.get(name));
    if (typing) typers.set(name, setTimeout(() => { typers.delete(name); renderTyping(); }, 4000));
    else typers.delete(name);
    renderTyping();
  });

  socket.on('muted', ({ muted: value }) => {
    setMuted(value);
    showToast({
      title: value ? 'The host muted you' : 'You can talk again',
      text: value ? "You can still read along, but you can't send messages." : 'The host unmuted you.',
      tone: value ? 'warn' : 'info',
    });
  });

  socket.on('removed-from-room', () => {
    showGone('You were removed', 'The host removed you from this room.');
  });

  socket.on('replaced', () => {
    showGone('Open in another tab', 'You joined this room from another tab or window, so this one was closed.');
  });

  socket.on('expired', () => showGone());

  socket.on('closed', ({ by }) => {
    closing = true;
    clearTimeout(countdownTimer);
    closeAllDialogs();
    updateComposer();
    // Let the fuse burn out before the room disappears.
    els.fuse.classList.add('burning-out');
    els.fuseFill.style.width = '0%';
    const who = by === me ? 'You' : by;
    setTimeout(() => showGone('This room was ended', `${who} ended the room. Every message went with it.`), 1600);
  });
}

/* ---------- Waiting for a scheduled room ---------- */

function showWaiting() {
  els.waitingTitle.textContent = room.name;
  els.waitingWhen.textContent = `Opens ${formatWhen(room.opensAt)}. The fuse starts then.`;
  closeDialog(els.nameDialog, { restoreFocus: false });
  openDialog(els.waitingDialog, els.waitingInvite);
  rememberRoom();
  clearInterval(waitingTimer);
  const tick = () => {
    const left = room.opensAt - serverClock.now();
    if (left <= 0) {
      clearInterval(waitingTimer);
      closeDialog(els.waitingDialog, { restoreFocus: false });
      showNameDialog();
      return;
    }
    els.waitingCountdown.textContent = `${formatUntil(left)} to go`;
  };
  tick();
  waitingTimer = setInterval(tick, 1000);
}

function showNameDialog() {
  els.nameInput.value = els.nameInput.value || storage.get('nickname') || '';
  els.passcodeField.hidden = !room.locked || Boolean(storage.get(hostKeyName));
  openDialog(els.nameDialog, els.nameInput);
  els.nameInput.select();
}

/* ---------- Joining ---------- */

els.nameForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  els.nameError.hidden = true;
  passcode = els.passcodeInput.value;
  // Audio can only start after a click, so this is the moment to set it up.
  try { audio ??= new (window.AudioContext || window.webkitAudioContext)(); } catch { /* no sound */ }
  const result = await join(els.nameInput.value.trim());
  if (result.error) {
    if (result.notOpen) {
      room = result.room;
      showWaiting();
      return;
    }
    els.nameError.textContent = result.error;
    els.nameError.hidden = false;
    if (result.needsPasscode) {
      els.passcodeField.hidden = false;
      els.passcodeInput.focus();
      els.passcodeInput.select();
    }
    return;
  }
  enterRoom(result);
  renderHistory(result.history);
  els.input.focus();
  offerNotifications();
  offerTouchTip();
});

/* ---------- Composer ---------- */

let typingSentAt = 0;
let typingStopTimer = null;

function stopTyping() {
  clearTimeout(typingStopTimer);
  if (typingSentAt) socket.emit('typing', false);
  typingSentAt = 0;
}

els.input.addEventListener('input', () => {
  resizeInput();
  mentionIndex = 0;
  updateMentions();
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

  if (context?.mode === 'edit') {
    socket.emit('edit', { id: context.id, text }, (result) => {
      if (result?.error) toastError('Not edited', result.error);
    });
    clearContext();
    stopTyping();
    return;
  }

  if (!text && !pendingImage) return;
  const payload = { text, replyTo: context?.mode === 'reply' ? context.id : undefined, ttl: ttl || undefined };
  if (pendingImage) payload.image = pendingImage;
  els.sendButton.disabled = true;
  socket.emit('message', payload, (result) => {
    els.sendButton.disabled = muted || closing;
    if (result?.error) toastError('Not sent', result.error);
  });
  setInputText('');
  clearContext();
  clearAttachment();
  closeMentions();
  stopTyping();
});

els.input.addEventListener('keydown', (event) => {
  if (!els.mentionList.hidden) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      mentionIndex = (mentionIndex + step + mentionMatches.length) % mentionMatches.length;
      updateMentions();
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      pickMention(mentionMatches[mentionIndex]);
      return;
    }
    if (event.key === 'Escape') {
      closeMentions();
      return;
    }
  }
  if (event.key === 'Escape') {
    if (context) clearContext();
    else if (pendingImage) clearAttachment();
  }
  // Enter sends (Shift+Enter adds a line). Ctrl/Cmd+Enter always sends, even on
  // touch screens. Not while an input method is composing, e.g. Japanese or Chinese.
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
    const send = event.ctrlKey || event.metaKey || (!event.shiftKey && enterSends());
    if (send) {
      event.preventDefault();
      // The send button is disabled while a message is on its way; don't send twice.
      if (!els.sendButton.disabled) els.composer.requestSubmit();
      return;
    }
  }
  // Up arrow in an empty box edits your last message, like most chat apps.
  if (event.key === 'ArrowUp' && !els.input.value && !context) {
    const last = [...els.messages.querySelectorAll('.message.mine')].reverse()
      .find((li) => !messageLog.get(Number(li.dataset.id))?.poll);
    if (last) {
      event.preventDefault();
      setContext('edit', last);
    }
  }
});

els.input.addEventListener('paste', (event) => {
  const file = [...(event.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
  if (file) {
    event.preventDefault();
    attachImage(file);
  }
});

// Keep focus in the input while picking from the list.
els.mentionList.addEventListener('mousedown', (event) => event.preventDefault());
els.mentionList.addEventListener('click', (event) => {
  const option = event.target.closest('[data-name]');
  if (option) pickMention(option.dataset.name);
});
els.input.addEventListener('blur', closeMentions);
els.contextCancel.addEventListener('click', () => { clearContext(); els.input.focus(); });

els.attach.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', () => attachImage(els.fileInput.files[0]));
els.attachmentRemove.addEventListener('click', () => { clearAttachment(); els.input.focus(); });

let dragDepth = 0;
const hasFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
els.chat.addEventListener('dragenter', (event) => {
  if (!hasFiles(event) || els.attach.disabled) return;
  dragDepth += 1;
  els.chat.classList.add('dragging');
});
els.chat.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) els.chat.classList.remove('dragging');
});
els.chat.addEventListener('dragover', (event) => {
  if (hasFiles(event)) event.preventDefault();
});
els.chat.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  els.chat.classList.remove('dragging');
  attachImage([...event.dataTransfer.files].find((f) => f.type.startsWith('image/')));
});

els.ttl.addEventListener('click', () => {
  const next = TTL_CHOICES[(TTL_CHOICES.indexOf(ttl) + 1) % TTL_CHOICES.length];
  setTtl(next);
  showToast({
    title: next ? `Messages disappear after ${next === 60 ? '1 minute' : '1 hour'}` : 'Disappearing messages off',
    text: next ? 'Applies to what you send from now on.' : 'Your messages last as long as the room.',
  });
});

els.extend.addEventListener('click', extendRoom);

/* ---------- Message and member actions ---------- */

/** Two-step confirm for destructive buttons: the first click arms it for 3 seconds. */
function confirmClick(button, label) {
  if (button.classList.contains('armed')) return true;
  const previous = button.getAttribute('aria-label');
  button.classList.add('armed');
  button.setAttribute('aria-label', label);
  button.title = label;
  setTimeout(() => {
    button.classList.remove('armed');
    button.setAttribute('aria-label', previous);
    button.title = previous;
  }, 3000);
  return false;
}

els.messages.addEventListener('click', (event) => {
  const li = event.target.closest('.message');
  if (!li || !me) return;
  const id = Number(li.dataset.id);

  const photo = event.target.closest('.photo');
  if (photo) {
    els.lightboxImage.src = photo.src;
    els.lightboxImage.alt = photo.alt;
    openDialog(els.lightbox);
    return;
  }
  if (event.target.closest('[data-reply]')) {
    li.classList.remove('picking');
    setContext('reply', li);
    return;
  }
  if (event.target.closest('[data-edit]')) {
    li.classList.remove('picking');
    setContext('edit', li);
    return;
  }
  const del = event.target.closest('[data-delete]');
  if (del) {
    if (!confirmClick(del, 'Click again to delete')) return;
    socket.emit('delete', { id }, (result) => {
      if (result?.error) toastError('Not deleted', result.error);
    });
    return;
  }
  const quote = event.target.closest('[data-jump]');
  if (quote) {
    jumpToMessage(quote.dataset.jump);
    return;
  }
  const option = event.target.closest('[data-option]');
  if (option) {
    socket.emit('vote', { id, option: Number(option.dataset.option) }, (result) => {
      if (result?.error) toastError('Vote not counted', result.error);
    });
    return;
  }
  const emojiButton = event.target.closest('[data-emoji]');
  if (emojiButton) {
    socket.emit('react', { messageId: id, emoji: emojiButton.dataset.emoji }, (result) => {
      if (result?.error) toastError('Reaction not added', result.error);
    });
    li.classList.remove('picking');
    return;
  }
  if (event.target.closest('.link-card')) return;
  // On touch screens there is no hover, so tapping a bubble opens the actions.
  if (event.target.closest('.bubble')) {
    for (const open of els.messages.querySelectorAll('.picking')) if (open !== li) open.classList.remove('picking');
    li.classList.toggle('picking');
  }
});

els.memberList.addEventListener('click', (event) => {
  const li = event.target.closest('li');
  if (!li) return;
  if (event.target.closest('[data-rename]')) {
    els.renameInput.value = me;
    els.renameError.hidden = true;
    openDialog(els.renameDialog, els.renameInput);
    els.renameInput.select();
    return;
  }
  const action = event.target.closest('[data-moderate]');
  if (!action) return;
  if (action.dataset.moderate === 'remove' && !confirmClick(action, `Click again to remove ${li.dataset.name}`)) {
    action.textContent = 'Sure?';
    setTimeout(() => { action.textContent = 'Remove'; }, 3000);
    return;
  }
  socket.emit('moderate', { name: li.dataset.name, action: action.dataset.moderate }, (result) => {
    if (result?.error) toastError('Could not do that', result.error);
  });
});

els.renameForm.addEventListener('submit', (event) => {
  event.preventDefault();
  els.renameError.hidden = true;
  socket.emit('rename', { name: els.renameInput.value.trim() }, (result) => {
    if (result?.error) {
      els.renameError.textContent = result.error;
      els.renameError.hidden = false;
      return;
    }
    // The server sends the updated member list right after.
    me = result.you;
    storage.set('nickname', me);
    closeDialog(els.renameDialog);
  });
});

/* ---------- Polls ---------- */

function addPollOption() {
  const count = els.pollOptions.children.length;
  if (count >= 6) return null;
  const input = el('input');
  input.type = 'text';
  input.maxLength = 80;
  input.placeholder = `Option ${count + 1}`;
  input.setAttribute('aria-label', `Option ${count + 1}`);
  els.pollOptions.append(input);
  els.pollAddOption.hidden = els.pollOptions.children.length >= 6;
  return input;
}

els.newPoll.addEventListener('click', () => {
  els.pollForm.reset();
  els.pollOptions.replaceChildren();
  addPollOption();
  addPollOption();
  els.pollError.hidden = true;
  openDialog(els.pollDialog, els.pollQuestion);
});

els.pollAddOption.addEventListener('click', () => addPollOption()?.focus());

els.pollForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const options = [...els.pollOptions.querySelectorAll('input')].map((i) => i.value.trim()).filter(Boolean);
  socket.emit('poll', { question: els.pollQuestion.value, options }, (result) => {
    if (result?.error) {
      els.pollError.textContent = result.error;
      els.pollError.hidden = false;
      return;
    }
    closeDialog(els.pollDialog);
  });
});

/* ---------- Invite, end room, members panel, saving ---------- */

els.copyLink.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(els.inviteUrl.value);
    els.copyLabel.textContent = 'Copied';
  } catch {
    // Clipboard blocked: select the link so it can be copied by hand.
    els.inviteUrl.select();
    const mac = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform ?? navigator.platform ?? '');
    els.copyLabel.textContent = mac ? 'Press ⌘C' : 'Press Ctrl+C';
  }
  setTimeout(() => { els.copyLabel.textContent = 'Copy'; }, 2000);
});

function openInvite() {
  els.inviteUrl.value = `${window.location.origin}/r/${encodeURIComponent(roomId)}`;
  if (!els.inviteQr.src) els.inviteQr.src = `/api/rooms/${encodeURIComponent(roomId)}/qr.svg`;
  els.inviteLocked.hidden = !room?.locked;
  openDialog(els.inviteDialog, els.copyLink);
}

els.invite.addEventListener('click', openInvite);
els.waitingInvite.addEventListener('click', openInvite);

els.endRoom.addEventListener('click', () => openDialog(els.endDialog));
els.endConfirm.addEventListener('click', () => {
  els.endConfirm.disabled = true;
  socket.emit('close', null, (result) => {
    els.endConfirm.disabled = false;
    if (result?.error) {
      closeDialog(els.endDialog);
      toastError('Could not end the room', result.error);
    }
  });
});

els.here.addEventListener('click', () => toggleMembersPanel(!document.body.classList.contains('members-open')));
els.membersClose.addEventListener('click', () => toggleMembersPanel(false));
els.membersBackdrop.addEventListener('click', () => toggleMembersPanel(false));
els.saveCopy.addEventListener('click', saveTranscript);
els.goneSave.addEventListener('click', saveTranscript);

// Shared dialog behaviour: close buttons, backdrop clicks and Escape.
for (const dialog of dialogs()) {
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog || event.target.closest('[data-close]')) closeDialog(dialog);
  });
}
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const top = openLayers.at(-1)?.dialog;
  if (top && dialogs().includes(top)) {
    closeDialog(top);
    return;
  }
  if (document.body.classList.contains('members-open')) toggleMembersPanel(false);
});

els.messages.addEventListener('scroll', updateJumpButton);
els.jump.addEventListener('click', scrollToBottom);
document.addEventListener('visibilitychange', () => {
  markSeen();
  if (me && socket?.connected) socket.emit('presence', { away: document.visibilityState !== 'visible' });
});

(async function init() {
  setTtl(0);
  const sentAt = Date.now();
  const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`);
  if (!res.ok) {
    showGone('Room not found', 'This room never existed or has already vanished, along with its messages.');
    return;
  }
  room = await res.json();
  serverClock.sync(room.serverNow, sentAt);
  els.title.textContent = room.name;
  els.joinRoomName.textContent = room.name;
  updateTitle();
  connect();
  if (room.opensAt > serverClock.now()) showWaiting();
  else showNameDialog();
})();
