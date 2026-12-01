'use strict';

const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const express = require('express');
const proxyaddr = require('proxy-addr');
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
const { createLimiter } = require('./limits');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MINUTE = 60 * 1000;
const RATE_LIMIT_COUNT = 10;
const RATE_LIMIT_WINDOW_MS = 10 * 1000;
const MAX_SOCKET_PAYLOAD = 3_000_000; // room for one image
// Member lists go out at most this often per room when people come and go from the tab.
const MEMBER_BROADCAST_MS = 1000;

/** Default abuse limits. Each is { count, windowMs }; tests can override them. */
const LIMITS = {
  demo: { count: 6, windowMs: 60 * MINUTE }, // demo rooms per visitor
  rooms: { count: 10, windowMs: 60 * MINUTE }, // rooms created per visitor
  passcode: { count: 5, windowMs: 15 * MINUTE }, // wrong passcodes per visitor, per room
  typing: { count: 10, windowMs: 5 * 1000 }, // typing signals per connection
};

/**
 * Sent with every response. The Content-Security-Policy only lets pages run
 * this site's own scripts and styles, so even if a bug let someone inject
 * markup into a message, the browser wouldn't run it. Images may also come
 * from https sites (link previews) and data: URLs (a photo you're about to send).
 */
const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  // Room links are secret-ish, so don't pass them to other sites in the Referer header.
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

/** "3 minutes" style wording for a wait. */
function waitFor(ms) {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE));
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/**
 * Builds the HTTP + Socket.IO server. Call `listen` on the returned
 * httpServer to start it, and `close` to shut everything down.
 *
 * `previewer(url)` resolves to link-preview data or null; pass `null` to
 * turn previews off. `trustProxy` is for running behind a load balancer.
 * `clientIpHeader` names a header a CDN sets to the visitor's address (such as
 * Cloudflare's cf-connecting-ip). Rate limits then use it on every route. Only
 * set it when the CDN overwrites that header, or visitors could forge it.
 */
function createChatServer({
  state = new ChatState(),
  sweepIntervalMs = 15 * 1000,
  previewer = createPreviewer(),
  trustProxy = false,
  clientIpHeader = null,
  limits = {},
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', trustProxy);
  app.use((_req, res, next) => {
    res.set(SECURITY_HEADERS);
    next();
  });
  app.use(express.json({ limit: '4kb' }));

  const limit = { ...LIMITS, ...limits };
  const demoLimit = createLimiter(limit.demo);
  const roomLimit = createLimiter(limit.rooms);
  const passcodeLimit = createLimiter(limit.passcode);

  // Visitor addresses for rate limits. A CDN's client-address header wins when
  // configured, because proxy chains can differ between page requests and
  // WebSocket connections. Otherwise honour `trustProxy` as Express does.
  const ipHeader = clientIpHeader ? clientIpHeader.toLowerCase() : null;
  const fromHeader = (request) => {
    const value = ipHeader && request.headers[ipHeader];
    return typeof value === 'string' && net.isIP(value.trim()) ? value.trim() : null;
  };
  const requestIp = (req) => fromHeader(req) ?? req.ip;
  const socketIp = (socket) => fromHeader(socket.request) ?? proxyaddr(socket.request, app.get('trust proxy fn'));

  // Demo rooms are cheap to make, so cap them per visitor address.
  app.post('/api/demo', (req, res) => {
    const ip = requestIp(req);
    if (!demoLimit.allowed(ip)) {
      return res.status(429).json({ error: 'You have opened a lot of demo rooms. Try one of them, or start your own room.' });
    }
    const room = createDemoRoom(state);
    if (!room) return res.status(503).json({ error: 'Too many open rooms right now. Try again later.' });
    demoLimit.hit(ip);
    res.status(201).json(roomInfo(room, state.now()));
  });

  app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: state.rooms.size }));

  // Off by default. Turn on with SHOW_PROXY_CHAIN=1 on a new host to see how many
  // proxies add themselves to X-Forwarded-For, then set TRUST_PROXY to match.
  // Page requests and live (WebSocket) connections can take different routes,
  // so the live-connection view is available as the `debug:proxy-chain` event.
  const showProxyChain = process.env.SHOW_PROXY_CHAIN === '1';
  const proxyChain = (request, seenAs) => ({
    forwardedFor: request.headers['x-forwarded-for'] ?? null,
    cfConnectingIp: request.headers['cf-connecting-ip'] ?? null,
    trueClientIp: request.headers['true-client-ip'] ?? null,
    realIp: request.headers['x-real-ip'] ?? null,
    socketAddress: request.socket.remoteAddress,
    seenAs,
  });
  if (showProxyChain) {
    app.get('/debug/proxy-chain', (req, res) => res.json(proxyChain(req, requestIp(req))));
  }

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
    // Rooms are capped overall, so one visitor mustn't be able to take them all.
    const ip = requestIp(req);
    if (!roomLimit.hit(ip)) {
      const wait = roomLimit.retryAfter(ip);
      res.set('Retry-After', String(Math.ceil(wait / 1000)));
      return res.status(429).json({ error: `You've started a lot of rooms. Try again in ${waitFor(wait)}.` });
    }
    const room = state.createRoom({ name, lifetimeHours, passcode, opensAt });
    if (!room) {
      const error = opensAt > state.now()
        ? 'Too many rooms are scheduled right now. Start yours now, or try again later.'
        : 'Too many open rooms right now. Try again later.';
      return res.status(503).json({ error });
    }
    res.status(201).json({ ...roomInfo(room, state.now()), hostKey: room.hostKey });
  });

  app.get('/api/rooms/:id', (req, res) => {
    const room = state.getRoom(req.params.id);
    if (!room) return res.status(404).json({ error: 'This room does not exist or has expired.' });
    res.json({ ...roomInfo(room, state.now()), members: state.members(room.id).length });
  });

  app.get('/api/rooms/:id/qr.svg', async (req, res) => {
    const room = state.getRoom(req.params.id);
    if (!room) return res.status(404).end();
    const invite = `${req.protocol}://${req.get('host')}/r/${encodeURIComponent(room.id)}`;
    const svg = await QRCode.toString(invite, { type: 'svg', margin: 1, color: { dark: '#171a2c', light: '#ffffff' } });
    res.type('image/svg+xml').set('Cache-Control', 'private, max-age=3600').send(svg);
  });

  // Photos load from their own link instead of riding along with every
  // message list. The link's token is only ever sent to people in the room.
  app.get('/api/rooms/:id/images/:messageId/:token', (req, res) => {
    const photo = state.imageFor(req.params.id, Number(req.params.messageId), req.params.token);
    if (!photo) return res.status(404).end();
    res.set({
      'Content-Type': photo.type,
      // A link always shows the same photo, so browsers may keep it; private
      // keeps shared caches from storing it.
      'Cache-Control': 'private, max-age=86400, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
    }).send(photo.data);
  });

  app.get('/r/:id', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'room.html')));
  app.use(express.static(PUBLIC_DIR));

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, { maxHttpBufferSize: MAX_SOCKET_PAYLOAD });

  function broadcastMembers(roomId) {
    io.to(roomId).emit('members', state.memberList(roomId));
  }

  // Throttled member updates for away/back changes: the first goes out at
  // once, and any that follow within MEMBER_BROADCAST_MS are folded into one.
  const memberThrottle = new Map(); // roomId -> { pending }
  function broadcastMembersSoon(roomId) {
    const waiting = memberThrottle.get(roomId);
    if (waiting) {
      waiting.pending = true;
      return;
    }
    broadcastMembers(roomId);
    const entry = { pending: false };
    memberThrottle.set(roomId, entry);
    setTimeout(() => {
      memberThrottle.delete(roomId);
      if (entry.pending && state.getRoom(roomId)) broadcastMembersSoon(roomId);
    }, MEMBER_BROADCAST_MS).unref();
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
    const sentAt = [];
    const typingLimit = createLimiter({ ...limit.typing, maxKeys: 1 });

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

    if (showProxyChain) {
      socket.on('debug:proxy-chain', (_payload, ack) => ackOf(ack)(proxyChain(socket.request, socketIp(socket))));
    }

    socket.on('join', (payload, ack) => {
      if (typeof ack !== 'function') return;
      if (roomId) return ack({ error: 'Already in a room.' });
      const room = state.getRoom(payload?.roomId);
      if (!room) return ack({ error: 'This room does not exist or has expired.' });
      if (!state.isOpen(room)) return ack({ error: 'This room has not opened yet.', notOpen: true, room: roomInfo(room, state.now()) });
      const isHost = state.isHost(room.id, payload?.hostKey);
      if (!isHost && room.passcodeHash) {
        // Wrong guesses are counted per visitor and room, so reconnecting doesn't reset them.
        const guessKey = `${room.id}|${socketIp(socket)}`;
        if (!passcodeLimit.allowed(guessKey)) {
          const wait = waitFor(passcodeLimit.retryAfter(guessKey));
          return ack({ error: `Too many wrong passcodes. Try again in ${wait}.`, needsPasscode: true });
        }
        if (!state.checkPasscode(room.id, payload?.passcode)) {
          // An empty first try just means "this room has a passcode", so it isn't counted.
          if (payload?.passcode) passcodeLimit.hit(guessKey);
          return ack({ error: payload?.passcode ? 'That passcode is not right.' : 'This room needs a passcode.', needsPasscode: true });
        }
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
        room: roomInfo(room, state.now()),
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
          io.to(room.id).emit('message', state.messageView(room.id, hello));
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
      if (text === null || (!text && !image)) return reply({ error: 'Messages must be 1-1000 characters and up to 30 lines.' });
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
      io.to(roomId).emit('message', state.messageView(roomId, message));
      reply({ ok: true, id: message.id });
      attachPreview(roomId, message);
    });

    socket.on('edit', (payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked();
      if (error) return reply({ error });
      const text = payload?.text ? sanitizeMessage(payload.text) : '';
      if (text === null) return reply({ error: 'Messages must be 1-1000 characters and up to 30 lines.' });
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
      io.to(roomId).emit('message', state.messageView(roomId, message));
      reply({ ok: true, id: message.id });
    });

    socket.on('vote', (payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked();
      if (error) return reply({ error });
      const message = state.vote(roomId, Number(payload?.id), Number(payload?.option), member.memberId);
      if (!message) return reply({ error: 'That vote could not be counted.' });
      io.to(roomId).emit('poll', { id: message.id, poll: state.pollView(roomId, message) });
      reply({ ok: true });
    });

    socket.on('extend', (_payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked();
      if (error) return reply({ error });
      const room = state.extendRoom(roomId, 1);
      if (!room) return reply({ error: `Rooms can last ${MAX_LIFETIME_HOURS} hours at most.` });
      io.to(roomId).emit('room', roomInfo(room, state.now()));
      io.to(roomId).emit('system', { text: `${member.name} added an hour`, time: Date.now() });
      reply({ ok: true, room: roomInfo(room, state.now()) });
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
        io.to(roomId).emit('reactions', { id, reactions: state.reactionsView(roomId, message) });
        if (message.poll) io.to(roomId).emit('poll', { id, poll: state.pollView(roomId, message) });
      }
      broadcastMembers(roomId);
    });

    socket.on('presence', (payload) => {
      if (!roomId || !state.getRoom(roomId)) return;
      if (state.setAway(roomId, socket.id, Boolean(payload?.away))) broadcastMembersSoon(roomId);
    });

    socket.on('react', (payload, ack) => {
      const reply = ackOf(ack);
      const error = blocked();
      if (error) return reply({ error });
      const message = state.toggleReaction(roomId, Number(payload?.messageId), payload?.emoji, member.memberId);
      if (!message) return reply({ error: 'That reaction could not be added.' });
      io.to(roomId).emit('reactions', { id: message.id, reactions: state.reactionsView(roomId, message) });
      reply({ ok: true });
    });

    socket.on('typing', (isTyping) => {
      if (!roomId || !member || state.isMuted(roomId, member)) return;
      // Clients send a few of these a second at most; drop anything beyond that.
      if (!typingLimit.hit('typing')) return;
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
