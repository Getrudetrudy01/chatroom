'use strict';

const crypto = require('node:crypto');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const LIFETIME_HOURS = [1, 3, 6, 12, 24];
const DEFAULT_LIFETIME_HOURS = 6;
const MAX_LIFETIME_HOURS = 24;
const MAX_SCHEDULE_AHEAD = 7 * DAY;
const REACTIONS = ['👍', '😂', '❤️', '🎉', '😮'];
const MESSAGE_TTL_SECONDS = [60, 60 * 60];
const HISTORY_LIMIT = 200;
const MAX_ROOMS = 500; // open at once
const MAX_SCHEDULED_ROOMS = 100; // booked to open later, counted separately
const MAX_MESSAGE_LENGTH = 1000;
const MAX_MESSAGE_LINES = 30;
const MAX_ROOM_NAME_LENGTH = 60;
const PASSCODE_LENGTH = { min: 4, max: 32 };
const REPLY_EXCERPT_LENGTH = 140;
const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,24}$/;
const POLL = { questionLength: 200, optionLength: 80, minOptions: 2, maxOptions: 6 };

// Images live in memory only, so they are budgeted per room and overall.
const MAX_IMAGE_LENGTH = 2_000_000; // characters of data URL, about 1.5 MB of image
const ROOM_IMAGE_BUDGET = 12_000_000;
const TOTAL_IMAGE_BUDGET = 200_000_000;
const IMAGE_PATTERN = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;
const IMAGE_PATTERN_PARTS = /^data:image\/(png|jpeg|webp|gif);base64,(.*)$/;

/**
 * Validates a nickname. Nicknames have no spaces so that @mentions are
 * unambiguous. Returns null when invalid.
 */
function sanitizeName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().replace(/^@/, '');
  return NAME_PATTERN.test(name) ? name : null;
}

/**
 * Normalises a room's display name. Falls back to a default when empty.
 * Returns null when too long or not a string.
 */
function sanitizeRoomName(raw) {
  if (raw === undefined || raw === null) return 'Pop-up room';
  if (typeof raw !== 'string') return null;
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length > MAX_ROOM_NAME_LENGTH) return null;
  return name || 'Pop-up room';
}

/**
 * Validates a lifetime in hours against the allowed choices.
 * Returns null when invalid.
 */
function sanitizeLifetime(raw) {
  if (raw === undefined || raw === null) return DEFAULT_LIFETIME_HOURS;
  const hours = Number(raw);
  return LIFETIME_HOURS.includes(hours) ? hours : null;
}

/**
 * Validates an optional room passcode. Returns '' for no passcode, the
 * trimmed passcode when valid, and null when invalid.
 */
function sanitizePasscode(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') return null;
  const passcode = raw.trim();
  if (passcode === '') return '';
  return passcode.length >= PASSCODE_LENGTH.min && passcode.length <= PASSCODE_LENGTH.max ? passcode : null;
}

/**
 * Validates an optional start time for a scheduled room. Returns `now` when
 * absent, the timestamp when it is in the next week, and null otherwise.
 */
function sanitizeOpensAt(raw, now) {
  if (raw === undefined || raw === null || raw === '') return now;
  const opensAt = Number(raw);
  if (!Number.isFinite(opensAt)) return null;
  if (opensAt <= now) return now;
  return opensAt - now <= MAX_SCHEDULE_AHEAD ? Math.round(opensAt) : null;
}

/**
 * Validates and trims a message body. Line breaks are kept, but runs of
 * blank lines shrink to one and a message can have at most MAX_MESSAGE_LINES
 * lines, so nobody can post a wall of empty space. Returns null when invalid.
 */
function sanitizeMessage(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length === 0 || text.length > MAX_MESSAGE_LENGTH) return null;
  if (text.split('\n').length > MAX_MESSAGE_LINES) return null;
  return text;
}

/** Accepts a base64 data URL of a common image type. Returns null when invalid. */
function sanitizeImage(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_IMAGE_LENGTH) return null;
  return IMAGE_PATTERN.test(raw) ? raw : null;
}

/** Validates a poll. Returns { question, options } or null. */
function sanitizePoll(raw) {
  const question = sanitizeMessage(raw?.question);
  if (!question || question.length > POLL.questionLength || !Array.isArray(raw.options)) return null;
  const options = raw.options
    .map((option) => (typeof option === 'string' ? option.trim().replace(/\s+/g, ' ') : ''))
    .filter(Boolean);
  if (options.length < POLL.minOptions || options.length > POLL.maxOptions) return null;
  if (options.some((option) => option.length > POLL.optionLength)) return null;
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return null;
  return { question, options };
}

function sanitizeTtl(raw) {
  if (raw === undefined || raw === null || raw === 0) return 0;
  const seconds = Number(raw);
  return MESSAGE_TTL_SECONDS.includes(seconds) ? seconds : null;
}

function hash(value) {
  return crypto.createHash('sha256').update(value).digest();
}

/** Constant-time comparison of two strings via their hashes. */
function sameSecret(a, b) {
  return typeof a === 'string' && typeof b === 'string' && crypto.timingSafeEqual(hash(a), hash(b));
}

/** Short, readable stand-in for a message, used in reply quotes. */
function excerptOf(message) {
  if (message.poll) return `📊 ${message.poll.question}`.slice(0, REPLY_EXCERPT_LENGTH);
  if (message.image || message.imageRemoved) return `📷 ${message.text || 'Photo'}`.slice(0, REPLY_EXCERPT_LENGTH);
  return message.text.slice(0, REPLY_EXCERPT_LENGTH);
}

/** Keys that identify a person for mutes and removals: their nickname and their browser. */
function personKeys(name, clientId) {
  const keys = [`name:${name.toLowerCase()}`];
  if (clientId) keys.push(`client:${clientId}`);
  return keys;
}

/**
 * In-memory store of temporary rooms, their members and message history.
 * A room and its messages are gone once it expires. The only time anything
 * touches disk is a snapshot taken during a graceful restart (see snapshot()).
 */
class ChatState {
  constructor({
    historyLimit = HISTORY_LIMIT,
    maxRooms = MAX_ROOMS,
    maxScheduled = MAX_SCHEDULED_ROOMS,
    imageBudget = TOTAL_IMAGE_BUDGET,
    now = Date.now,
  } = {}) {
    this.historyLimit = historyLimit;
    this.maxRooms = maxRooms;
    this.maxScheduled = maxScheduled;
    this.now = now;
    this.rooms = new Map();
    this.nextMessageId = 1;
    this.imageBytes = 0;
    this.imageBudget = imageBudget;
  }

  /** How many rooms are open now, and how many are scheduled to open later. */
  roomCounts() {
    const now = this.now();
    let scheduled = 0;
    for (const room of this.rooms.values()) if (room.opensAt > now) scheduled += 1;
    return { open: this.rooms.size - scheduled, scheduled };
  }

  /**
   * Creates a room, or returns null when the cap for its kind is reached.
   * Open rooms and scheduled rooms have separate caps, so rooms booked days
   * ahead can't use up the slots people need for rooms they want right now.
   */
  createRoom({ name, lifetimeHours, passcode = '', opensAt = null }) {
    const createdAt = this.now();
    // Anything not in the future opens right away, on this clock.
    if (!opensAt || opensAt < createdAt) opensAt = createdAt;
    const counts = this.roomCounts();
    if (opensAt > createdAt ? counts.scheduled >= this.maxScheduled : counts.open >= this.maxRooms) return null;
    let id;
    do {
      id = crypto.randomBytes(6).toString('base64url');
    } while (this.rooms.has(id));
    const room = {
      id,
      name,
      createdAt,
      opensAt,
      expiresAt: opensAt + lifetimeHours * HOUR,
      // Lets whoever created the room end it early and moderate. Only they are given it.
      hostKey: crypto.randomBytes(18).toString('base64url'),
      passcodeHash: passcode ? hash(passcode) : null,
      members: new Map(),
      memberIds: new Map(),
      people: new Map(), // memberId -> latest nickname, for naming reactions and votes
      muted: new Set(),
      banned: new Set(),
      history: [],
      imageBytes: 0,
    };
    this.rooms.set(id, room);
    return room;
  }

  getRoom(id) {
    const room = this.rooms.get(id);
    if (!room || room.expiresAt <= this.now()) return null;
    return room;
  }

  isOpen(room) {
    return room.opensAt <= this.now();
  }

  /** Deletes a room and everything in it. Returns whether it existed. */
  closeRoom(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return false;
    this.imageBytes -= room.imageBytes;
    return this.rooms.delete(roomId);
  }

  isHost(roomId, hostKey) {
    const room = this.getRoom(roomId);
    return Boolean(room) && sameSecret(hostKey, room.hostKey);
  }

  checkPasscode(roomId, passcode) {
    const room = this.getRoom(roomId);
    if (!room) return false;
    if (!room.passcodeHash) return true;
    return typeof passcode === 'string' && crypto.timingSafeEqual(hash(passcode.trim()), room.passcodeHash);
  }

  /** Removes expired rooms and returns their ids. */
  sweepExpired() {
    const expired = [];
    for (const [id, room] of this.rooms) {
      if (room.expiresAt <= this.now()) {
        this.closeRoom(id);
        expired.push(id);
      }
    }
    return expired;
  }

  /** Removes disappearing messages whose time is up. Returns [{ roomId, ids }]. */
  sweepExpiredMessages() {
    const now = this.now();
    const removed = [];
    for (const room of this.rooms.values()) {
      const ids = [];
      room.history = room.history.filter((message) => {
        if (!message.expiresAt || message.expiresAt > now) return true;
        this.forgetImage(room, message);
        ids.push(message.id);
        return false;
      });
      if (ids.length) removed.push({ roomId: room.id, ids });
    }
    return removed;
  }

  /**
   * Adds time to a room's fuse, never past MAX_LIFETIME_HOURS from when it
   * opened. Returns the room, or null when it is gone or already capped.
   */
  extendRoom(roomId, hours = 1) {
    const room = this.getRoom(roomId);
    if (!room) return null;
    const cap = maxExpiresAt(room);
    if (room.expiresAt >= cap) return null;
    room.expiresAt = Math.min(cap, room.expiresAt + hours * HOUR);
    return room;
  }

  findMessage(roomId, messageId) {
    return this.rooms.get(roomId)?.history.find((m) => m.id === messageId) ?? null;
  }

  /**
   * Toggles a person's reaction on a message. People are identified by
   * memberId, so a new nickname can't react twice and a reused nickname
   * doesn't inherit someone else's reactions. Returns the updated message,
   * or null when the message, emoji or person is not valid.
   */
  toggleReaction(roomId, messageId, emoji, memberId) {
    if (!REACTIONS.includes(emoji) || !memberId) return null;
    const message = this.findMessage(roomId, messageId);
    if (!message) return null;
    const ids = message.reactions[emoji] ?? [];
    const next = ids.includes(memberId) ? ids.filter((id) => id !== memberId) : [...ids, memberId];
    if (next.length) message.reactions[emoji] = next;
    else delete message.reactions[emoji];
    return message;
  }

  /** The name to show for a memberId: their current or last-used nickname. */
  nameOf(roomId, memberId) {
    return this.rooms.get(roomId)?.people.get(memberId) ?? 'someone';
  }

  /** Reactions as sent to browsers: { emoji: [{ id, name }] }. */
  reactionsView(roomId, message) {
    return Object.fromEntries(Object.entries(message.reactions).map(
      ([emoji, ids]) => [emoji, ids.map((id) => ({ id, name: this.nameOf(roomId, id) }))],
    ));
  }

  /** A poll as sent to browsers, with each vote as { id, name }. */
  pollView(roomId, message) {
    const { question, options } = message.poll;
    return {
      question,
      options: options.map((o) => ({ text: o.text, votes: o.votes.map((id) => ({ id, name: this.nameOf(roomId, id) })) })),
    };
  }

  /**
   * A message as sent to browsers, with reactions and votes named. Photos are
   * sent as a link (imageUrl) rather than inline, so joining or reconnecting
   * doesn't re-send every photo in the room. The link carries a random token
   * that only people in the room are given.
   */
  messageView(roomId, message) {
    const { image, imageToken, ...rest } = message;
    const view = { ...rest, reactions: this.reactionsView(roomId, message) };
    if (image) {
      // Rooms restored from older snapshots have photos without tokens yet.
      if (!imageToken) message.imageToken = crypto.randomBytes(12).toString('base64url');
      view.imageUrl = `/api/rooms/${encodeURIComponent(roomId)}/images/${message.id}/${message.imageToken}`;
    }
    if (message.poll) view.poll = this.pollView(roomId, message);
    return view;
  }

  /**
   * The photo for an image link, as { type, data } with the bytes decoded,
   * or null when the room, message, photo or token doesn't match.
   */
  imageFor(roomId, messageId, token) {
    if (!this.getRoom(roomId)) return null;
    const message = this.findMessage(roomId, messageId);
    if (!message?.image || !message.imageToken || typeof token !== 'string') return null;
    if (!sameSecret(token, message.imageToken)) return null;
    const [, type, base64] = message.image.match(IMAGE_PATTERN_PARTS);
    return { type: `image/${type}`, data: Buffer.from(base64, 'base64') };
  }

  /** Finds who holds a nickname (ignoring case): { socketId, clientId } or null. */
  findMember(roomId, name) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const lower = name.toLowerCase();
    for (const [socketId, member] of room.members) {
      if (member.name.toLowerCase() === lower) return { socketId, ...member };
    }
    return null;
  }

  getMember(roomId, socketId) {
    return this.rooms.get(roomId)?.members.get(socketId) ?? null;
  }

  isNameTaken(roomId, name) {
    return this.findMember(roomId, name) !== null;
  }

  /**
   * Adds a member. `clientId` identifies the browser, so a refreshed tab can
   * reclaim its nickname and keep authorship of its messages. Returns the
   * member, whose public `memberId` marks the messages they send.
   */
  join(roomId, socketId, name, clientId = null) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    let memberId = clientId ? room.memberIds.get(clientId) : null;
    if (!memberId) {
      memberId = crypto.randomBytes(8).toString('base64url');
      if (clientId) room.memberIds.set(clientId, memberId);
    }
    const member = { name, clientId, memberId, away: false };
    room.members.set(socketId, member);
    room.people.set(memberId, name);
    return member;
  }

  leave(roomId, socketId) {
    this.rooms.get(roomId)?.members.delete(socketId);
  }

  /** Sorted nicknames. */
  members(roomId) {
    return this.memberList(roomId).map((m) => m.name);
  }

  /** Sorted public view of who's here: [{ name, away, muted }]. */
  memberList(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return [];
    return [...room.members.values()]
      .map((m) => ({ name: m.name, away: m.away, muted: this.isMuted(roomId, m) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  setAway(roomId, socketId, away) {
    const member = this.getMember(roomId, socketId);
    if (!member || member.away === away) return false;
    member.away = away;
    return true;
  }

  /**
   * Changes a member's nickname. Reactions and votes are stored by memberId,
   * so they follow automatically. Returns { from, touched } with the ids of
   * messages whose reactions or votes now show the new name, or { error }.
   */
  rename(roomId, socketId, newName) {
    const room = this.rooms.get(roomId);
    const member = room?.members.get(socketId);
    if (!member) return { error: 'You are not in this room.' };
    const holder = this.findMember(roomId, newName);
    if (holder && holder.socketId !== socketId) return { error: `Someone called "${newName}" is already here.` };
    if (room.banned.has(`name:${newName.toLowerCase()}`)) return { error: 'That nickname is not allowed in this room.' };

    const from = member.name;
    if (this.isMuted(roomId, member)) room.muted.add(`name:${newName.toLowerCase()}`);
    member.name = newName;
    room.people.set(member.memberId, newName);

    const id = member.memberId;
    const touched = room.history
      .filter((m) => Object.values(m.reactions).some((ids) => ids.includes(id))
        || m.poll?.options.some((o) => o.votes.includes(id)))
      .map((m) => m.id);
    return { from, touched };
  }

  isMuted(roomId, member) {
    const room = this.rooms.get(roomId);
    return Boolean(room) && personKeys(member.name, member.clientId).some((key) => room.muted.has(key));
  }

  /** Mutes or unmutes whoever has `name`. Returns their socket id, or null. */
  setMuted(roomId, name, muted) {
    const room = this.rooms.get(roomId);
    const target = this.findMember(roomId, name);
    if (!room || !target) return null;
    for (const key of personKeys(target.name, target.clientId)) {
      if (muted) room.muted.add(key);
      else room.muted.delete(key);
    }
    return target.socketId;
  }

  /** Bars whoever has `name` from coming back. Returns their socket id, or null. */
  ban(roomId, name) {
    const room = this.rooms.get(roomId);
    const target = this.findMember(roomId, name);
    if (!room || !target) return null;
    for (const key of personKeys(target.name, target.clientId)) room.banned.add(key);
    return target.socketId;
  }

  isBanned(roomId, name, clientId) {
    const room = this.rooms.get(roomId);
    return Boolean(room) && personKeys(name, clientId).some((key) => room.banned.has(key));
  }

  /** The room's messages as sent to browsers. */
  history(roomId) {
    const room = this.rooms.get(roomId);
    return room ? room.history.map((m) => this.messageView(roomId, m)) : [];
  }

  /** Whether an image of `length` characters fits the overall memory budget. */
  canStoreImage(length) {
    return this.imageBytes + length <= this.imageBudget;
  }

  forgetImage(room, message) {
    if (!message.image) return;
    room.imageBytes -= message.image.length;
    this.imageBytes -= message.image.length;
    message.image = null;
    delete message.imageToken;
    message.imageRemoved = true;
  }

  /**
   * Adds a message. `text` may be empty when there's an image or poll.
   * `ttl` (seconds) makes it disappear on its own.
   */
  addMessage(roomId, { name, memberId = null, text = '', replyTo, image = null, poll = null, ttl = 0 }) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const time = this.now();
    const message = { id: this.nextMessageId++, name, by: memberId, text, time, reactions: {} };
    if (memberId) room.people.set(memberId, name);
    // Keep a snapshot of the original so the quote survives history trimming.
    const original = replyTo ? room.history.find((m) => m.id === replyTo) : null;
    if (original) message.replyTo = { id: original.id, name: original.name, text: excerptOf(original) };
    if (ttl) message.expiresAt = time + ttl * 1000;
    if (poll) message.poll = { question: poll.question, options: poll.options.map((text) => ({ text, votes: [] })) };
    if (image) {
      // Make room in this room's budget by dropping its oldest images first.
      for (const old of room.history) {
        if (room.imageBytes + image.length <= ROOM_IMAGE_BUDGET) break;
        this.forgetImage(room, old);
      }
      message.image = image;
      message.imageToken = crypto.randomBytes(12).toString('base64url');
      room.imageBytes += image.length;
      this.imageBytes += image.length;
    }

    room.history.push(message);
    if (room.history.length > this.historyLimit) {
      for (const dropped of room.history.splice(0, room.history.length - this.historyLimit)) {
        this.forgetImage(room, dropped);
      }
    }
    return message;
  }

  /** Edits your own message's text. Returns the message, or null. */
  editMessage(roomId, messageId, memberId, text) {
    const message = this.findMessage(roomId, messageId);
    if (!message || !memberId || message.by !== memberId || message.poll) return null;
    if (!text && !message.image) return null;
    message.text = text;
    message.editedAt = this.now();
    return message;
  }

  /** Deletes your own message, or any message when `asHost`. Returns whether it was removed. */
  deleteMessage(roomId, messageId, memberId, { asHost = false } = {}) {
    const room = this.rooms.get(roomId);
    const index = room ? room.history.findIndex((m) => m.id === messageId) : -1;
    if (index === -1) return false;
    const message = room.history[index];
    if (!asHost && (!memberId || message.by !== memberId)) return false;
    this.forgetImage(room, message);
    room.history.splice(index, 1);
    return true;
  }

  /**
   * Votes for one option as `memberId`; voting for your current choice takes
   * the vote back. One vote per person, whatever nickname they use.
   */
  vote(roomId, messageId, optionIndex, memberId) {
    const message = this.findMessage(roomId, messageId);
    const options = message?.poll?.options;
    if (!memberId || !options || !Number.isInteger(optionIndex) || !options[optionIndex]) return null;
    const already = options[optionIndex].votes.includes(memberId);
    for (const option of options) option.votes = option.votes.filter((id) => id !== memberId);
    if (!already) options[optionIndex].votes.push(memberId);
    return message;
  }

  setPreview(roomId, messageId, preview) {
    const message = this.findMessage(roomId, messageId);
    if (!message) return null;
    message.preview = preview;
    return message;
  }

  /**
   * Everything needed to bring rooms back after a restart. Members are left
   * out: their connections end with the process and they rejoin on reconnect.
   */
  snapshot() {
    return {
      version: 2,
      savedAt: this.now(),
      nextMessageId: this.nextMessageId,
      rooms: [...this.rooms.values()].map((room) => ({
        ...room,
        passcodeHash: room.passcodeHash ? room.passcodeHash.toString('base64') : null,
        members: undefined,
        memberIds: [...room.memberIds],
        people: [...room.people],
        muted: [...room.muted],
        banned: [...room.banned],
      })),
    };
  }

  /**
   * Loads a snapshot, skipping rooms that expired in the meantime. Returns how
   * many came back. Version 1 snapshots stored nicknames in reactions and votes;
   * those become stand-in ids that keep showing the same names.
   */
  restore(data) {
    if (data?.version !== 1 && data?.version !== 2) return 0;
    this.nextMessageId = Math.max(this.nextMessageId, data.nextMessageId);
    let restored = 0;
    for (const saved of data.rooms) {
      if (saved.expiresAt <= this.now() || this.rooms.has(saved.id)) continue;
      const room = {
        ...saved,
        passcodeHash: saved.passcodeHash ? Buffer.from(saved.passcodeHash, 'base64') : null,
        members: new Map(),
        memberIds: new Map(saved.memberIds),
        people: new Map(saved.people ?? []),
        muted: new Set(saved.muted),
        banned: new Set(saved.banned),
        imageBytes: saved.history.reduce((sum, m) => sum + (m.image?.length ?? 0), 0),
      };
      if (data.version === 1) upgradeV1Room(room);
      this.imageBytes += room.imageBytes;
      this.rooms.set(room.id, room);
      restored += 1;
    }
    return restored;
  }
}

function maxExpiresAt(room) {
  return room.opensAt + MAX_LIFETIME_HOURS * HOUR;
}

/** Converts a version 1 room, whose reactions and votes hold nicknames, to memberIds. */
function upgradeV1Room(room) {
  const idFor = (name) => {
    const id = `legacy:${name.toLowerCase()}`;
    room.people.set(id, name);
    return id;
  };
  for (const message of room.history) {
    if (message.by) room.people.set(message.by, message.name);
    for (const [emoji, names] of Object.entries(message.reactions)) message.reactions[emoji] = names.map(idFor);
    for (const option of message.poll?.options ?? []) option.votes = option.votes.map(idFor);
  }
}

/**
 * Public, serialisable view of a room. `serverNow` is the server's clock at
 * the time, so browsers can correct for their own clock being off when they
 * count down to `opensAt` and `expiresAt`.
 */
function roomInfo(room, now = Date.now()) {
  return {
    id: room.id,
    name: room.name,
    createdAt: room.createdAt,
    opensAt: room.opensAt,
    expiresAt: room.expiresAt,
    maxExpiresAt: maxExpiresAt(room),
    locked: Boolean(room.passcodeHash),
    serverNow: now,
  };
}

module.exports = {
  ChatState,
  DEFAULT_LIFETIME_HOURS,
  LIFETIME_HOURS,
  MAX_LIFETIME_HOURS,
  MAX_MESSAGE_LENGTH,
  MAX_SCHEDULE_AHEAD,
  MESSAGE_TTL_SECONDS,
  POLL,
  REACTIONS,
  roomInfo,
  sanitizeImage,
  sanitizeLifetime,
  sanitizeMessage,
  sanitizeName,
  sanitizeOpensAt,
  sanitizePasscode,
  sanitizePoll,
  sanitizeRoomName,
  sanitizeTtl,
};
