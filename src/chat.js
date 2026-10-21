'use strict';

const DEFAULT_ROOMS = ['general', 'random', 'tech'];
const HISTORY_LIMIT = 100;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_NAME_LENGTH = 24;
const ROOM_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,23}$/;

/**
 * Validates and normalises a nickname. Returns null when invalid.
 */
function sanitizeName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) return null;
  return name;
}

/**
 * Validates and normalises a room name. Returns null when invalid.
 */
function sanitizeRoom(raw) {
  if (typeof raw !== 'string') return null;
  const room = raw.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-');
  return ROOM_NAME_PATTERN.test(room) ? room : null;
}

/**
 * Validates and normalises a message body. Returns null when invalid.
 */
function sanitizeMessage(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length === 0 || text.length > MAX_MESSAGE_LENGTH) return null;
  return text;
}

/**
 * In-memory store of rooms, their members and recent message history.
 */
class ChatState {
  constructor({ rooms = DEFAULT_ROOMS, historyLimit = HISTORY_LIMIT } = {}) {
    this.historyLimit = historyLimit;
    this.rooms = new Map();
    this.nextMessageId = 1;
    for (const room of rooms) this.ensureRoom(room);
  }

  ensureRoom(name) {
    if (!this.rooms.has(name)) {
      this.rooms.set(name, { name, members: new Map(), history: [] });
    }
    return this.rooms.get(name);
  }

  listRooms() {
    return [...this.rooms.values()].map((room) => ({
      name: room.name,
      count: room.members.size,
    }));
  }

  isNameTaken(room, name, exceptSocketId) {
    const lower = name.toLowerCase();
    for (const [socketId, member] of this.ensureRoom(room).members) {
      if (socketId !== exceptSocketId && member.toLowerCase() === lower) return true;
    }
    return false;
  }

  join(room, socketId, name) {
    this.ensureRoom(room).members.set(socketId, name);
  }

  leave(room, socketId) {
    const entry = this.rooms.get(room);
    if (!entry) return;
    entry.members.delete(socketId);
  }

  members(room) {
    const entry = this.rooms.get(room);
    return entry ? [...entry.members.values()].sort((a, b) => a.localeCompare(b)) : [];
  }

  history(room) {
    const entry = this.rooms.get(room);
    return entry ? [...entry.history] : [];
  }

  addMessage(room, message) {
    const entry = this.ensureRoom(room);
    const stored = { id: this.nextMessageId++, room, time: Date.now(), ...message };
    entry.history.push(stored);
    if (entry.history.length > this.historyLimit) {
      entry.history.splice(0, entry.history.length - this.historyLimit);
    }
    return stored;
  }
}

module.exports = {
  ChatState,
  DEFAULT_ROOMS,
  MAX_MESSAGE_LENGTH,
  MAX_NAME_LENGTH,
  sanitizeName,
  sanitizeRoom,
  sanitizeMessage,
};
