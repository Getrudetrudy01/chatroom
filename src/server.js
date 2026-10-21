'use strict';

const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { Server } = require('socket.io');
const {
  ChatState,
  LIFETIME_HOURS,
  roomInfo,
  sanitizeLifetime,
  sanitizeMessage,
  sanitizeName,
  sanitizeRoomName,
} = require('./chat');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const RATE_LIMIT_COUNT = 10;
const RATE_LIMIT_WINDOW_MS = 10 * 1000;

/**
 * Builds the HTTP + Socket.IO server. Call `listen` on the returned
 * httpServer to start it, and `close` to shut everything down.
 */
function createChatServer({ state = new ChatState(), sweepIntervalMs = 30 * 1000 } = {}) {
  const app = express();
  app.use(express.json({ limit: '4kb' }));

  app.post('/api/rooms', (req, res) => {
    const name = sanitizeRoomName(req.body?.name);
    const lifetimeHours = sanitizeLifetime(req.body?.lifetimeHours);
    if (name === null) return res.status(400).json({ error: 'Room name is too long.' });
    if (lifetimeHours === null) {
      return res.status(400).json({ error: `Lifetime must be one of ${LIFETIME_HOURS.join(', ')} hours.` });
    }
    const room = state.createRoom({ name, lifetimeHours });
    if (!room) return res.status(503).json({ error: 'Too many open rooms right now. Try again later.' });
    res.status(201).json(roomInfo(room));
  });

  app.get('/api/rooms/:id', (req, res) => {
    const room = state.getRoom(req.params.id);
    if (!room) return res.status(404).json({ error: 'This room does not exist or has expired.' });
    res.json({ ...roomInfo(room), members: state.members(room.id).length });
  });

  app.get('/r/:id', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'room.html')));
  app.use(express.static(PUBLIC_DIR));

  const httpServer = http.createServer(app);
  const io = new Server(httpServer);

  io.on('connection', (socket) => {
    let roomId = null;
    let name = null;
    const sentAt = [];

    socket.on('join', (payload, ack) => {
      if (typeof ack !== 'function') return;
      if (roomId) return ack({ error: 'Already in a room.' });
      const room = state.getRoom(payload?.roomId);
      if (!room) return ack({ error: 'This room does not exist or has expired.' });
      const requested = sanitizeName(payload?.name);
      if (!requested) {
        return ack({ error: 'Nicknames are 1-24 letters, numbers, dots, dashes or underscores.' });
      }
      if (state.isNameTaken(room.id, requested)) {
        return ack({ error: `Someone called "${requested}" is already here. Pick another nickname.` });
      }

      roomId = room.id;
      name = requested;
      state.join(roomId, socket.id, name);
      socket.join(roomId);
      ack({ room: roomInfo(room), you: name, history: state.history(roomId), members: state.members(roomId) });
      socket.to(roomId).emit('system', { text: `${name} joined`, time: Date.now() });
      io.to(roomId).emit('members', state.members(roomId));
    });

    socket.on('message', (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!roomId || !state.getRoom(roomId)) return reply({ error: 'You are not in an active room.' });
      const text = sanitizeMessage(payload?.text);
      if (!text) return reply({ error: 'Messages must be 1-1000 characters.' });

      const now = Date.now();
      while (sentAt.length && now - sentAt[0] > RATE_LIMIT_WINDOW_MS) sentAt.shift();
      if (sentAt.length >= RATE_LIMIT_COUNT) return reply({ error: 'Slow down a little.' });
      sentAt.push(now);

      const message = state.addMessage(roomId, { name, text });
      io.to(roomId).emit('message', message);
      reply({ ok: true, id: message.id });
    });

    socket.on('typing', (isTyping) => {
      if (!roomId) return;
      socket.to(roomId).emit('typing', { name, typing: Boolean(isTyping) });
    });

    socket.on('disconnect', () => {
      if (!roomId) return;
      state.leave(roomId, socket.id);
      if (state.getRoom(roomId)) {
        io.to(roomId).emit('system', { text: `${name} left`, time: Date.now() });
        io.to(roomId).emit('members', state.members(roomId));
      }
    });
  });

  const sweeper = setInterval(() => {
    for (const id of state.sweepExpired()) {
      io.to(id).emit('expired');
      io.in(id).disconnectSockets(true);
    }
  }, sweepIntervalMs);
  sweeper.unref();

  function close() {
    clearInterval(sweeper);
    return new Promise((resolve) => io.close(() => resolve()));
  }

  return { app, httpServer, io, state, close };
}

module.exports = { createChatServer };
