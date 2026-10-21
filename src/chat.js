'use strict';

const crypto = require('node:crypto');

const HOUR = 60 * 60 * 1000;
const LIFETIME_HOURS = [1, 3, 6, 12, 24];
const DEFAULT_LIFETIME_HOURS = 6;
const HISTORY_LIMIT = 200;
const MAX_ROOMS = 500;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_ROOM_NAME_LENGTH = 60;
const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,24}$/;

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
 * Validates and trims a message body. Returns null when invalid.
 */
function sanitizeMessage(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length === 0 || text.length > MAX_MESSAGE_LENGTH) return null;
  return text;
}

/**
 * In-memory store of temporary rooms, their members and message history.
 * Nothing is persisted: a room and its messages are gone once it expires.
 */
class ChatState {
  constructor({ historyLimit = HISTORY_LIMIT, maxRooms = MAX_ROOMS, now = Date.now } = {}) {
    this.historyLimit = historyLimit;
    this.maxRooms = maxRooms;
    this.now = now;
    this.rooms = new Map();
    this.nextMessageId = 1;
  }

  createRoom({ name, lifetimeHours }) {
    if (this.rooms.size >= this.maxRooms) return null;
    let id;
    do {
      id = crypto.randomBytes(6).toString('base64url');
    } while (this.rooms.has(id));
    const createdAt = this.now();
    const room = {
      id,
      name,
      createdAt,
      expiresAt: createdAt + lifetimeHours * HOUR,
      members: new Map(),
      history: [],
    };
    this.rooms.set(id, room);
    return room;
  }

  getRoom(id) {
    const room = this.rooms.get(id);
    if (!room || room.expiresAt <= this.now()) return null;
    return room;
  }

  /** Removes expired rooms and returns their ids. */
  sweepExpired() {
    const expired = [];
    for (const [id, room] of this.rooms) {
      if (room.expiresAt <= this.now()) {
        this.rooms.delete(id);
        expired.push(id);
      }
    }
    return expired;
  }

  isNameTaken(roomId, name) {
    const room = this.rooms.get(roomId);
    if (!room) return false;
    const lower = name.toLowerCase();
    for (const member of room.members.values()) {
      if (member.toLowerCase() === lower) return true;
    }
    return false;
  }

  join(roomId, socketId, name) {
    this.rooms.get(roomId)?.members.set(socketId, name);
  }

  leave(roomId, socketId) {
    this.rooms.get(roomId)?.members.delete(socketId);
  }

  members(roomId) {
    const room = this.rooms.get(roomId);
    return room ? [...room.members.values()].sort((a, b) => a.localeCompare(b)) : [];
  }

  history(roomId) {
    const room = this.rooms.get(roomId);
    return room ? [...room.history] : [];
  }

  addMessage(roomId, { name, text }) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const message = { id: this.nextMessageId++, name, text, time: this.now() };
    room.history.push(message);
    if (room.history.length > this.historyLimit) {
      room.history.splice(0, room.history.length - this.historyLimit);
    }
    return message;
  }
}

/** Public, serialisable view of a room. */
function roomInfo(room) {
  return { id: room.id, name: room.name, createdAt: room.createdAt, expiresAt: room.expiresAt };
}

module.exports = {
  ChatState,
  DEFAULT_LIFETIME_HOURS,
  LIFETIME_HOURS,
  MAX_MESSAGE_LENGTH,
  roomInfo,
  sanitizeLifetime,
  sanitizeMessage,
  sanitizeName,
  sanitizeRoomName,
};
