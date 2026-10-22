'use strict';

const http = require('node:http');
const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const {
  ChatState,
  LIFETIME_HOURS,
  MAX_LIFETIME_HOURS,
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
} = require('./chat');
const { createPreviewer, findUrl } = require('./preview');
const { DEMO_HOST, createDemoRoom, demoWelcome } = require('./demo');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const RATE_LIMIT_COUNT = 10;
const RATE_LIMIT_WINDOW_MS = 10 * 1000;
const MAX_PASSCODE_ATTEMPTS = 5;
const MAX_SOCKET_PAYLOAD = 3_000_000; // room for one image
const DEMO_LIMIT = { count: 6, windowMs: 60 * 60 * 1000 }; // demo rooms per visitor

/**
 * Builds the HTTP + Socket.IO server. Call `listen` on the returned
 * httpServer to start it, and `close` to shut everything down.
 *
 * `previewer(url)` resolves to link-preview data or null; pass `null` to
 * turn previews off. `trustProxy` is for running behind a load balancer.
 */
function createChatServer({
  state = new ChatState(),
  sweepIntervalMs = 15 * 1000,
  previewer = createPreviewer(),
  trustProxy = false,
} = {}) {
  const app = express();
  if (trustProxy) app.set('trust proxy', trustProxy);
  app.use(express.json({ limit: '4kb' }));

  // Demo rooms are cheap to make, so cap them per visitor address.
  const demoRequests = new Map();
  app.post('/api/demo', (req, res) => {
    const now = Date.now();
    const recent = (demoRequests.get(req.ip) ?? []).filter((t) => now - t < DEMO_LIMIT.windowMs);
    if (recent.length >= DEMO_LIMIT.count) {
      return res.status(429).json({ error: 'You have opened a lot of demo rooms. Try one of them, or start your own room.' });
    }
    const room = createDemoRoom(state);
    if (!room) return res.status(503).json({ error: 'Too many open rooms right now. Try again later.' });
    demoRequests.set(req.ip, [...recent, now]);
    if (demoRequests.size > 10_000) demoRequests.delete(demoRequests.keys().next().value);
    res.status(201).json(roomInfo(room));
  });

  app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: state.rooms.size }));

  app.post('/api/rooms', (req, res) => {
    const name = sanitizeRoomName(req.body?.name);
    const lifetimeHours = sanitizeLifetime(req.body?.lifetimeHours);
    const passcode = sanitizePasscode(req.body?.passcode);
    const opensAt = sanitizeOpensAt(req.body?.opensAt, state.now());
    if (name === null) return res.status(400).json({ error: 'Room name is too long.' });
    if (passcode === null) return res.status(400).json({ error: 'Passcodes are 4-32 characters.' });
    if (opensAt === null) return res.status(400).json({ error: 'Rooms can be scheduled up to a week ahead.' });
    if (lifetimeHours === null) {
      return res.status(400).json({ error: `Lifetime must be one of ${LIFETIME_HOURS.join(', ')} hours.` });
    }
    const room = state.createRoom({ name, lifetimeHours, passcode, opensAt });
    if (!room) return res.status(503).json({ error: 'Too many open rooms right now. Try again later.' });
    res.status(201).json({ ...roomInfo(room), hostKey: room.hostKey });
  });

  app.get('/api/rooms/:id', (req, res) => {
    const room = state.getRoom(req.params.id);
    if (!room) return res.status(404).json({ error: 'This room does not exist or has expired.' });
    res.json({ ...roomInfo(room), members: state.members(room.id).length });
  });

  app.get('/api/rooms/:id/qr.svg', async (req, res) => {
    const room = state.getRoom(req.params.id);
    if (!room) return res.status(404).end();
    const invite = `${req.protocol}://${req.get('host')}/r/${encodeURIComponent(room.id)}`;
    const svg = await QRCode.toString(invite, { type: 'svg', margin: 1, color: { dark: '#171a2c', light: '#ffffff' } });
    res.type('image/svg+xml').set('Cache-Control', 'private, max-age=3600').send(svg);
  });

  app.get('/r/:id', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'room.html')));
  app.use(express.static(PUBLIC_DIR));

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, { maxHttpBufferSize: MAX_SOCKET_PAYLOAD });

  function broadcastMembers(roomId) {
    io.to(roomId).emit('members', state.memberList(roomId));
  }

  /** Fetches a link preview in the background and sends it out when ready. */
  function attachPreview(roomId, message) {
    const url = previewer && findUrl(message.text);
    if (!url) return;
    previewer(url).then((preview) => {
      if (preview && state.setPreview(roomId, message.id, preview)) {
        io.to(roomId).emit('preview', { id: message.id, preview });
      }
    });
  }

  io.on('connection', (socket) => {
    let roomId = null;
    let member = null;
    let host = false;
    let passcodeAttempts = 0;
    const sentAt = [];

    /** Shared flood limit for anything a member broadcasts to the room. */
    function allowSend() {
      const now = Date.now();
      while (sentAt.length && now - sentAt[0] > RATE_LIMIT_WINDOW_MS) sentAt.shift();
      if (sentAt.length >= RATE_LIMIT_COUNT) return false;
      sentAt.push(now);
      return true;
    }

    /**
     * Common checks for anything that changes the room. Returns an error
     * message, or null when the action may go ahead.
     */
    function blocked({ speaking = true } = {}) {
      if (!roomId || !state.getRoom(roomId)) return 'You are not in an active room.';
      if (speaking && state.isMuted(roomId, member)) return 'The host has muted you in this room.';
      if (!allowSend()) return 'Slow down a little.';
      return null;
    }

    const ackOf = (ack) => (typeof ack === 'function' ? ack : () => {});

    socket.on('join', (payload, ack) => {
      if (typeof ack !== 'function') return;
      if (roomId) return ack({ error: 'Already in a room.' });
      const room = state.getRoom(payload?.roomId);
      if (!room) return ack({ error: 'This room does not exist or has expired.' });
      if (!state.isOpen(room)) return ack({ error: 'This room has not opened yet.', notOpen: true, room: roomInfo(room) });
      const isHost = state.isHost(room.id, payload?.hostKey);
      if (!isHost && !state.checkPasscode(room.id, payload?.passcode)) {
        passcodeAttempts += 1;
        if (passcodeAttempts > MAX_PASSCODE_ATTEMPTS) {
          return ack({ error: 'Too many wrong passcodes. Reload the page to try again.', needsPasscode: true });
        }
        return ack({ error: payload?.passcode ? 'That passcode is not right.' : 'This room needs a passcode.', needsPasscode: true });
      }
      const requested = sanitizeName(payload?.name);
      if (!requested) {
        return ack({ error: 'Nicknames are 1-24 letters, numbers, dots, dashes or underscores.' });
      }
      const clientId = typeof payload?.clientId === 'string' && payload.clientId.length <= 64 ? payload.clientId : null;
      if (!isHost && state.isBanned(room.id, requested, clientId)) {
        return ack({ error: 'The host removed you from this room.', banned: true });
      }
      const holder = state.findMember(room.id, requested);
      if (holder) {
        // Same browser (a refresh, or a second tab): hand the nickname over
        // quietly instead of locking them out until the old socket times out.
        const previous = clientId && holder.clientId === clientId && io.sockets.sockets.get(holder.socketId);
        if (!previous) {
          return ack({ error: `Someone called "${requested}" is already here. Pick another nickname.` });
        }
        state.leave(room.id, holder.socketId);
        previous.data.replaced = true;
        previous.emit('replaced');
        previous.disconnect(true);
      }

      roomId = room.id;
      host = isHost;
      member = state.join(roomId, socket.id, requested, clientId);
      socket.join(roomId);
      ack({
        room: roomInfo(room),
        you: member.name,
        memberId: member.memberId,
        host,
        muted: state.isMuted(roomId, member),
        history: state.history(roomId),
        members: state.memberList(roomId),
      });
      if (!holder) socket.to(roomId).emit('system', { text: `${member.name} joined`, time: Date.now() });
      broadcastMembers(roomId);
      // Greet the first visitor to a demo room; later ones see it in the history.
      if (room.demo && !room.welcomed && !holder) {
        room.welcomed = true;
        const visitor = member.name;
        setTimeout(() => {
          if (!state.getRoom(room.id)) return;
          const hello = state.addMessage(room.id, { name: DEMO_HOST, memberId: `demo-${DEMO_HOST}`, text: demoWelcome(visitor) });
          io.to(room.id).emit('message', hello);
        }, 1500).unref();
      }
    });

    socket.on('message', (payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked();
      if (error) return reply({ error });

      const image = payload?.image ? sanitizeImage(payload.image) : null;
      if (payload?.image && !image) return reply({ error: 'Images must be PNG, JPEG, WebP or GIF, up to about 1.5 MB.' });
      if (image && !state.canStoreImage(image.length)) return reply({ error: 'Image space is full right now. Try again later.' });
      const text = payload?.text ? sanitizeMessage(payload.text) : '';
      if (text === null || (!text && !image)) return reply({ error: 'Messages must be 1-1000 characters.' });
      const ttl = sanitizeTtl(payload?.ttl);
      if (ttl === null) return reply({ error: 'Disappearing messages last 1 minute or 1 hour.' });

      const message = state.addMessage(roomId, {
        name: member.name,
        memberId: member.memberId,
        text,
        image,
        ttl,
        replyTo: Number(payload?.replyTo) || undefined,
      });
      io.to(roomId).emit('message', message);
      reply({ ok: true, id: message.id });
      attachPreview(roomId, message);
    });

    socket.on('edit', (payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked();
      if (error) return reply({ error });
      const text = payload?.text ? sanitizeMessage(payload.text) : '';
      if (text === null) return reply({ error: 'Messages must be 1-1000 characters.' });
      const message = state.editMessage(roomId, Number(payload?.id), member.memberId, text);
      if (!message) return reply({ error: 'You can only edit your own messages.' });
      delete message.preview;
      io.to(roomId).emit('edited', { id: message.id, text: message.text, editedAt: message.editedAt });
      reply({ ok: true });
      attachPreview(roomId, message);
    });

    socket.on('delete', (payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked({ speaking: false });
      if (error) return reply({ error });
      const id = Number(payload?.id);
      if (!state.deleteMessage(roomId, id, member.memberId, { asHost: host })) {
        return reply({ error: 'You can only delete your own messages.' });
      }
      io.to(roomId).emit('removed', { ids: [id] });
      reply({ ok: true });
    });

    socket.on('poll', (payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked();
      if (error) return reply({ error });
      const poll = sanitizePoll(payload);
      if (!poll) return reply({ error: 'Polls need a question and 2-6 different options.' });
      const message = state.addMessage(roomId, { name: member.name, memberId: member.memberId, poll });
      io.to(roomId).emit('message', message);
      reply({ ok: true, id: message.id });
    });

    socket.on('vote', (payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked();
      if (error) return reply({ error });
      const message = state.vote(roomId, Number(payload?.id), Number(payload?.option), member.name);
      if (!message) return reply({ error: 'That vote could not be counted.' });
      io.to(roomId).emit('poll', { id: message.id, poll: message.poll });
      reply({ ok: true });
    });

    socket.on('extend', (_payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked();
      if (error) return reply({ error });
      const room = state.extendRoom(roomId, 1);
      if (!room) return reply({ error: `Rooms can last ${MAX_LIFETIME_HOURS} hours at most.` });
      io.to(roomId).emit('room', roomInfo(room));
      io.to(roomId).emit('system', { text: `${member.name} added an hour`, time: Date.now() });
      reply({ ok: true, room: roomInfo(room) });
    });

    socket.on('close', (_payload, ack) => {
      const reply = ackOf(ack);
      if (!roomId || !state.getRoom(roomId)) return reply({ error: 'You are not in an active room.' });
      if (!host) return reply({ error: 'Only the person who created this room can end it.' });
      const closing = roomId;
      state.closeRoom(closing);
      reply({ ok: true });
      io.to(closing).emit('closed', { by: member.name });
      io.in(closing).disconnectSockets(true);
    });

    socket.on('moderate', (payload, ack) => {
      const reply = ackOf(ack);
      if (!roomId || !state.getRoom(roomId)) return reply({ error: 'You are not in an active room.' });
      if (!host) return reply({ error: 'Only the host can do that.' });
      const target = state.findMember(roomId, String(payload?.name ?? ''));
      if (!target) return reply({ error: 'That person is no longer here.' });
      if (target.socketId === socket.id) return reply({ error: "You can't do that to yourself." });

      if (payload?.action === 'mute' || payload?.action === 'unmute') {
        const muted = payload.action === 'mute';
        state.setMuted(roomId, target.name, muted);
        io.to(target.socketId).emit('muted', { muted });
        io.to(roomId).emit('system', { text: `${target.name} was ${muted ? 'muted' : 'unmuted'} by the host`, time: Date.now() });
      } else if (payload?.action === 'remove') {
        state.ban(roomId, target.name);
        state.leave(roomId, target.socketId);
        const removed = io.sockets.sockets.get(target.socketId);
        if (removed) {
          removed.data.replaced = true; // no "left" notice; we announce it below
          removed.emit('removed-from-room');
          removed.disconnect(true);
        }
        io.to(roomId).emit('system', { text: `${target.name} was removed by the host`, time: Date.now() });
      } else {
        return reply({ error: 'Unknown action.' });
      }
      broadcastMembers(roomId);
      reply({ ok: true });
    });

    socket.on('rename', (payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked({ speaking: false });
      if (error) return reply({ error });
      const requested = sanitizeName(payload?.name);
      if (!requested) return reply({ error: 'Nicknames are 1-24 letters, numbers, dots, dashes or underscores.' });
      if (requested === member.name) return reply({ ok: true, you: member.name });
      const result = state.rename(roomId, socket.id, requested);
      if (result.error) return reply({ error: result.error });

      reply({ ok: true, you: member.name });
      io.to(roomId).emit('system', { text: `${result.from} is now ${member.name}`, time: Date.now() });
      io.to(roomId).emit('typing', { name: result.from, typing: false });
      for (const id of result.touched) {
        const message = state.findMessage(roomId, id);
        io.to(roomId).emit('reactions', { id, reactions: message.reactions });
        if (message.poll) io.to(roomId).emit('poll', { id, poll: message.poll });
      }
      broadcastMembers(roomId);
    });

    socket.on('presence', (payload) => {
      if (!roomId || !state.getRoom(roomId)) return;
      if (state.setAway(roomId, socket.id, Boolean(payload?.away))) broadcastMembers(roomId);
    });

    socket.on('react', (payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked();
      if (error) return reply({ error });
      const message = state.toggleReaction(roomId, Number(payload?.messageId), payload?.emoji, member.name);
      if (!message) return reply({ error: 'That reaction could not be added.' });
      io.to(roomId).emit('reactions', { id: message.id, reactions: message.reactions });
      reply({ ok: true });
    });

    socket.on('typing', (isTyping) => {
      if (!roomId || !member || state.isMuted(roomId, member)) return;
      socket.to(roomId).emit('typing', { name: member.name, typing: Boolean(isTyping) });
    });

    socket.on('disconnect', () => {
      if (!roomId || socket.data.replaced) return;
      state.leave(roomId, socket.id);
      if (state.getRoom(roomId)) {
        io.to(roomId).emit('system', { text: `${member.name} left`, time: Date.now() });
        broadcastMembers(roomId);
      }
    });
  });

  const sweeper = setInterval(() => {
    for (const id of state.sweepExpired()) {
      io.to(id).emit('expired');
      io.in(id).disconnectSockets(true);
    }
    for (const { roomId, ids } of state.sweepExpiredMessages()) {
      io.to(roomId).emit('removed', { ids });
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
