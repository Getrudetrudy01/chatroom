'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connectClient } = require('socket.io-client');
const { createChatServer } = require('../src/server');
const { ChatState } = require('../src/chat');

async function startServer(options) {
  // Link previews are off unless a test brings its own fake fetcher.
  const server = createChatServer({ previewer: null, ...options });
  await new Promise((resolve) => server.httpServer.listen(0, resolve));
  const url = `http://localhost:${server.httpServer.address().port}`;
  const clients = [];

  async function client() {
    const socket = connectClient(url, { transports: ['websocket'], forceNew: true });
    clients.push(socket);
    await new Promise((resolve) => socket.on('connect', resolve));
    return socket;
  }

  async function stop() {
    for (const socket of clients) socket.close();
    await server.close();
  }

  return { ...server, url, client, stop };
}

function emit(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

function next(socket, event) {
  return new Promise((resolve) => socket.once(event, resolve));
}

async function createRoom(url, body = {}) {
  const res = await fetch(`${url}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test('creates a room and serves its page', async (t) => {
  const server = await startServer();
  t.after(server.stop);

  const { status, body } = await createRoom(server.url, { name: 'Game night', lifetimeHours: 3 });
  assert.equal(status, 201);
  assert.equal(body.name, 'Game night');
  assert.equal(body.expiresAt - body.createdAt, 3 * 60 * 60 * 1000);

  const info = await fetch(`${server.url}/api/rooms/${body.id}`);
  assert.equal(info.status, 200);
  const page = await fetch(`${server.url}/r/${body.id}`);
  assert.match(await page.text(), /Pick a nickname/);

  assert.equal((await fetch(`${server.url}/api/rooms/nope`)).status, 404);
  assert.equal((await createRoom(server.url, { lifetimeHours: 2 })).status, 400);
});

test('members chat in real time and see history', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);

  const alice = await server.client();
  const joined = await emit(alice, 'join', { roomId: room.id, name: 'alice' });
  assert.equal(joined.you, 'alice');
  assert.deepEqual(joined.members, [{ name: 'alice', away: false, muted: false }]);
  assert.deepEqual((await emit(alice, 'message', { text: 'hello' })).ok, true);

  const bob = await server.client();
  const aliceSeesJoin = next(alice, 'system');
  const bobJoined = await emit(bob, 'join', { roomId: room.id, name: 'bob' });
  assert.deepEqual(bobJoined.history.map((m) => m.text), ['hello']);
  assert.deepEqual(bobJoined.members.map((m) => m.name), ['alice', 'bob']);
  assert.equal((await aliceSeesJoin).text, 'bob joined');

  const received = next(alice, 'message');
  await emit(bob, 'message', { text: 'hi @alice' });
  const message = await received;
  assert.equal(message.name, 'bob');
  assert.equal(message.text, 'hi @alice');
});

test('rejects duplicate nicknames, bad rooms and empty messages', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);

  const first = await server.client();
  await emit(first, 'join', { roomId: room.id, name: 'Sam' });

  const second = await server.client();
  assert.match((await emit(second, 'join', { roomId: room.id, name: 'sam' })).error, /already here/);
  assert.match((await emit(second, 'join', { roomId: 'missing', name: 'x' })).error, /expired/);
  assert.match((await emit(second, 'message', { text: 'hi' })).error, /not in an active room/);
  assert.match((await emit(first, 'message', { text: '   ' })).error, /1-1000/);
});

test('rate limits message floods', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  const socket = await server.client();
  await emit(socket, 'join', { roomId: room.id, name: 'fast' });

  const results = [];
  for (let i = 0; i < 11; i++) results.push(await emit(socket, 'message', { text: `m${i}` }));
  assert.equal(results.filter((r) => r.ok).length, 10);
  assert.match(results[10].error, /Slow down/);
});

test('expired rooms kick everyone out and disappear', async (t) => {
  let now = Date.now();
  const server = await startServer({ state: new ChatState({ now: () => now }), sweepIntervalMs: 20 });
  t.after(server.stop);
  const { body: room } = await createRoom(server.url, { lifetimeHours: 1 });
  const socket = await server.client();
  await emit(socket, 'join', { roomId: room.id, name: 'temp' });

  const expired = next(socket, 'expired');
  now += 60 * 60 * 1000;
  await expired;
  assert.equal((await fetch(`${server.url}/api/rooms/${room.id}`)).status, 404);
});

test('members can add time and react, and everyone sees it', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url, { lifetimeHours: 1 });
  const alice = await server.client();
  const bob = await server.client();
  await emit(alice, 'join', { roomId: room.id, name: 'alice' });
  const { memberId: bobId } = await emit(bob, 'join', { roomId: room.id, name: 'bob' });

  const updated = next(bob, 'room');
  assert.equal((await emit(alice, 'extend')).ok, true);
  assert.equal((await updated).expiresAt, room.expiresAt + 60 * 60 * 1000);

  const { id } = await emit(alice, 'message', { text: 'hello' });
  const reacted = next(alice, 'reactions');
  assert.equal((await emit(bob, 'react', { messageId: id, emoji: '🎉' })).ok, true);
  assert.deepEqual(await reacted, { id, reactions: { '🎉': [{ id: bobId, name: 'bob' }] } });
});

test('passcode rooms only let in people with the passcode, and the host', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  assert.equal((await createRoom(server.url, { passcode: 'abc' })).status, 400);
  const { body: room } = await createRoom(server.url, { passcode: 'open sesame' });
  assert.equal(room.locked, true);
  assert.equal(typeof room.hostKey, 'string');

  const guest = await server.client();
  const denied = await emit(guest, 'join', { roomId: room.id, name: 'guest' });
  assert.equal(denied.needsPasscode, true);
  assert.match((await emit(guest, 'join', { roomId: room.id, name: 'guest', passcode: 'nope' })).error, /not right/);
  assert.equal((await emit(guest, 'join', { roomId: room.id, name: 'guest', passcode: ' open sesame ' })).you, 'guest');

  const host = await server.client();
  const joined = await emit(host, 'join', { roomId: room.id, name: 'host', hostKey: room.hostKey });
  assert.equal(joined.host, true);
});

test('only the host can end a room, and everyone is told', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  const host = await server.client();
  const guest = await server.client();
  await emit(host, 'join', { roomId: room.id, name: 'host', hostKey: room.hostKey });
  assert.equal((await emit(guest, 'join', { roomId: room.id, name: 'guest', hostKey: 'guess' })).host, false);

  assert.match((await emit(guest, 'close')).error, /Only the person/);
  const closed = next(guest, 'closed');
  assert.equal((await emit(host, 'close')).ok, true);
  assert.deepEqual(await closed, { by: 'host' });
  assert.equal((await fetch(`${server.url}/api/rooms/${room.id}`)).status, 404);
});

test('replies quote the original message', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  const socket = await server.client();
  await emit(socket, 'join', { roomId: room.id, name: 'ana' });
  const { id } = await emit(socket, 'message', { text: 'Pizza or tacos?' });

  const received = next(socket, 'message');
  await emit(socket, 'message', { text: 'Tacos', replyTo: id });
  assert.deepEqual((await received).replyTo, { id, name: 'ana', text: 'Pizza or tacos?' });

  const qr = await fetch(`${server.url}/api/rooms/${room.id}/qr.svg`);
  assert.equal(qr.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.match(await qr.text(), /<svg/);
});

test('a refreshed tab takes back its own nickname, strangers cannot', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  const oldTab = await server.client();
  await emit(oldTab, 'join', { roomId: room.id, name: 'kim', clientId: 'browser-1' });

  const stranger = await server.client();
  assert.match((await emit(stranger, 'join', { roomId: room.id, name: 'kim', clientId: 'browser-2' })).error, /already here/);

  const replaced = next(oldTab, 'replaced');
  const newTab = await server.client();
  const joined = await emit(newTab, 'join', { roomId: room.id, name: 'kim', clientId: 'browser-1' });
  assert.equal(joined.you, 'kim');
  await replaced;
  assert.deepEqual(server.state.members(room.id), ['kim']);
});

test('scheduled rooms refuse joins until they open', async (t) => {
  let now = Date.now();
  const server = await startServer({ state: new ChatState({ now: () => now }) });
  t.after(server.stop);
  const { body: room } = await createRoom(server.url, { opensAt: now + 60 * 60 * 1000 });
  assert.equal(room.opensAt, now + 60 * 60 * 1000);
  assert.equal((await createRoom(server.url, { opensAt: now + 30 * 24 * 60 * 60 * 1000 })).status, 400);

  const socket = await server.client();
  assert.equal((await emit(socket, 'join', { roomId: room.id, name: 'early' })).notOpen, true);
  now += 60 * 60 * 1000;
  assert.equal((await emit(socket, 'join', { roomId: room.id, name: 'early' })).you, 'early');
});

test('the host can mute and remove people; removed people stay out', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  const host = await server.client();
  const troll = await server.client();
  await emit(host, 'join', { roomId: room.id, name: 'host', hostKey: room.hostKey });
  await emit(troll, 'join', { roomId: room.id, name: 'troll', clientId: 'troll-browser' });

  assert.match((await emit(troll, 'moderate', { name: 'host', action: 'mute' })).error, /Only the host/);
  const told = next(troll, 'muted');
  assert.equal((await emit(host, 'moderate', { name: 'troll', action: 'mute' })).ok, true);
  assert.deepEqual(await told, { muted: true });
  assert.match((await emit(troll, 'message', { text: 'spam' })).error, /muted/);

  const removed = next(troll, 'removed-from-room');
  assert.equal((await emit(host, 'moderate', { name: 'troll', action: 'remove' })).ok, true);
  await removed;
  const again = await server.client();
  assert.match((await emit(again, 'join', { roomId: room.id, name: 'new-name', clientId: 'troll-browser' })).error, /removed you/);
  assert.deepEqual(server.state.members(room.id), ['host']);
});

test('people can rename, edit, delete, vote and go away', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  const ana = await server.client();
  const bo = await server.client();
  await emit(ana, 'join', { roomId: room.id, name: 'ana', clientId: 'a' });
  const boJoined = await emit(bo, 'join', { roomId: room.id, name: 'bo', clientId: 'b' });
  assert.equal(typeof boJoined.memberId, 'string');

  const { id } = await emit(ana, 'message', { text: 'helo' });
  assert.match((await emit(bo, 'edit', { id, text: 'hacked' })).error, /own messages/);
  const edited = next(bo, 'edited');
  await emit(ana, 'edit', { id, text: 'hello' });
  assert.equal((await edited).text, 'hello');

  const removed = next(bo, 'removed');
  assert.equal((await emit(ana, 'delete', { id })).ok, true);
  assert.deepEqual(await removed, { ids: [id] });

  assert.match((await emit(ana, 'poll', { question: 'Q', options: ['one'] })).error, /2-6/);
  const { id: pollId } = await emit(ana, 'poll', { question: 'Pizza or tacos?', options: ['Pizza', 'Tacos'] });
  const voted = next(ana, 'poll');
  await emit(bo, 'vote', { id: pollId, option: 1 });
  assert.deepEqual((await voted).poll.options[1].votes, [{ id: boJoined.memberId, name: 'bo' }]);

  const renamed = next(ana, 'system');
  const pollRenamed = next(ana, 'poll');
  assert.equal((await emit(bo, 'rename', { name: 'bob' })).you, 'bob');
  assert.equal((await renamed).text, 'bo is now bob');
  assert.deepEqual((await pollRenamed).poll.options[1].votes, [{ id: boJoined.memberId, name: 'bob' }], 'the vote shows the new name');

  // Leaving and rejoining under another name doesn't give a second vote.
  bo.close();
  const boAgain = await server.client();
  const rejoined = await emit(boAgain, 'join', { roomId: room.id, name: 'robert', clientId: 'b' });
  assert.equal(rejoined.memberId, boJoined.memberId);
  const revoted = next(ana, 'poll');
  await emit(boAgain, 'vote', { id: pollId, option: 0 });
  assert.deepEqual((await revoted).poll.options.map((o) => o.votes.map((v) => v.name)), [['robert'], []]);

  const presence = next(ana, 'members');
  boAgain.emit('presence', { away: true });
  assert.deepEqual((await presence).find((m) => m.name === 'robert'), { name: 'robert', away: true, muted: false });
});

test('images and disappearing messages go out to the room', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  const socket = await server.client();
  await emit(socket, 'join', { roomId: room.id, name: 'pic' });

  assert.match((await emit(socket, 'message', { image: 'data:text/html;base64,AAAA' })).error, /PNG, JPEG/);
  const received = next(socket, 'message');
  const image = `data:image/jpeg;base64,${'B'.repeat(500)}`;
  await emit(socket, 'message', { image, ttl: 60 });
  const message = await received;
  assert.ok(message.expiresAt - message.time === 60_000);
  assert.match((await emit(socket, 'message', { text: 'x', ttl: 5 })).error, /1 minute or 1 hour/);

  // The photo travels as a link, not inside the message.
  assert.equal(message.image, undefined);
  assert.equal(message.imageToken, undefined);
  assert.match(message.imageUrl, new RegExp(`^/api/rooms/${room.id}/images/${message.id}/[\\w-]{16}$`));
  const photo = await fetch(`${server.url}${message.imageUrl}`);
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.match(photo.headers.get('cache-control'), /private/);
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), Buffer.from('B'.repeat(500), 'base64'));

  // Knowing the room and message isn't enough: the token must match.
  const guessed = message.imageUrl.replace(/[\w-]{16}$/, 'A'.repeat(16));
  assert.equal((await fetch(`${server.url}${guessed}`)).status, 404);

  // People joining later get the link too, and no photo data.
  const late = await server.client();
  const joined = await emit(late, 'join', { roomId: room.id, name: 'late' });
  const inHistory = joined.history.find((m) => m.id === message.id);
  assert.equal(inHistory.imageUrl, message.imageUrl);
  assert.ok(!JSON.stringify(joined.history).includes('base64'), 'no photo data in the history');

  // A deleted photo stops loading.
  await emit(socket, 'delete', { id: message.id });
  assert.equal((await fetch(`${server.url}${message.imageUrl}`)).status, 404);
});

test('links get a preview pushed after the message', async (t) => {
  const server = await startServer({
    previewer: async (url) => ({ url, title: 'Example', description: '', site: 'example.com', image: null }),
  });
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  const socket = await server.client();
  await emit(socket, 'join', { roomId: room.id, name: 'linker' });
  const preview = next(socket, 'preview');
  const { id } = await emit(socket, 'message', { text: 'look https://example.com/a' });
  assert.deepEqual(await preview, { id, preview: { url: 'https://example.com/a', title: 'Example', description: '', site: 'example.com', image: null } });

  const health = await (await fetch(`${server.url}/healthz`)).json();
  assert.equal(health.ok, true);
});

test('demo rooms come pre-filled, greet visitors, and are rate limited', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const res = await fetch(`${server.url}/api/demo`, { method: 'POST' });
  assert.equal(res.status, 201);
  const room = await res.json();
  assert.ok(room.expiresAt - Date.now() < 45 * 60 * 1000, 'fuse is part-burned');

  const socket = await server.client();
  const welcome = next(socket, 'message');
  const joined = await emit(socket, 'join', { roomId: room.id, name: 'visitor' });
  assert.ok(joined.history.some((m) => m.poll));
  assert.match((await welcome).text, /Welcome @visitor/);

  for (let i = 0; i < 5; i++) await fetch(`${server.url}/api/demo`, { method: 'POST' });
  assert.equal((await fetch(`${server.url}/api/demo`, { method: 'POST' })).status, 429);
});

test('one visitor can only start so many rooms', async (t) => {
  const server = await startServer({ limits: { rooms: { count: 2, windowMs: 60 * 60 * 1000 } } });
  t.after(server.stop);
  assert.equal((await createRoom(server.url)).status, 201);
  assert.equal((await createRoom(server.url)).status, 201);

  const res = await fetch(`${server.url}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get('retry-after')) > 0);
  assert.match((await res.json()).error, /Try again in 60 minutes/);
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('wrong passcodes are limited per visitor, even across reconnects', async (t) => {
  const server = await startServer({ limits: { passcode: { count: 2, windowMs: 15 * 60 * 1000 } } });
  t.after(server.stop);
  const { body: room } = await createRoom(server.url, { passcode: 'open sesame' });

  const guest = await server.client();
  // Joining without a passcode only finds out one is needed; it isn't a guess.
  assert.equal((await emit(guest, 'join', { roomId: room.id, name: 'guest' })).needsPasscode, true);
  for (let i = 0; i < 2; i++) {
    assert.match((await emit(guest, 'join', { roomId: room.id, name: 'guest', passcode: `guess${i}` })).error, /not right/);
  }

  // A fresh connection (a reload) doesn't reset the count, and even the right passcode waits.
  const again = await server.client();
  const blocked = await emit(again, 'join', { roomId: room.id, name: 'guest', passcode: 'open sesame' });
  assert.match(blocked.error, /Too many wrong passcodes\. Try again in 15 minutes/);
  assert.equal(blocked.needsPasscode, true);

  // The host isn't affected.
  const host = await server.client();
  assert.equal((await emit(host, 'join', { roomId: room.id, name: 'host', hostKey: room.hostKey })).host, true);
});

test('away/back flapping is folded into a few member updates', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  const ana = await server.client();
  await emit(ana, 'join', { roomId: room.id, name: 'ana' });
  const bo = await server.client();
  await emit(bo, 'join', { roomId: room.id, name: 'bo' });
  await new Promise((resolve) => setTimeout(resolve, 50)); // let join updates arrive

  const updates = [];
  ana.on('members', (list) => updates.push(list));
  for (let i = 0; i < 21; i++) bo.emit('presence', { away: i % 2 === 0 }); // 0..20, ends on away
  await new Promise((resolve) => setTimeout(resolve, 1300));

  assert.ok(updates.length >= 1 && updates.length <= 2, `got ${updates.length} updates`);
  assert.equal(updates.at(-1).find((m) => m.name === 'bo').away, true, 'the last update has the final state');
});

test('typing signals are capped per connection', async (t) => {
  const server = await startServer({ limits: { typing: { count: 3, windowMs: 5000 } } });
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  const ana = await server.client();
  await emit(ana, 'join', { roomId: room.id, name: 'ana' });
  const bo = await server.client();
  await emit(bo, 'join', { roomId: room.id, name: 'bo' });

  let seen = 0;
  ana.on('typing', () => { seen += 1; });
  for (let i = 0; i < 10; i++) bo.emit('typing', i % 2 === 0);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(seen, 3);
});

test('behind a proxy, passcode limits apply to each visitor, not the proxy', async (t) => {
  const server = await startServer({ trustProxy: 1, limits: { passcode: { count: 1, windowMs: 15 * 60 * 1000 } } });
  t.after(server.stop);
  const { body: room } = await createRoom(server.url, { passcode: 'open sesame' });
  const visitor = (ip) => {
    const socket = connectClient(server.url, { transports: ['websocket'], forceNew: true, extraHeaders: { 'X-Forwarded-For': ip } });
    t.after(() => socket.close());
    return new Promise((resolve) => socket.on('connect', () => resolve(socket)));
  };

  const guesser = await visitor('203.0.113.7');
  assert.match((await emit(guesser, 'join', { roomId: room.id, name: 'g', passcode: 'wrong' })).error, /not right/);
  assert.match((await emit(guesser, 'join', { roomId: room.id, name: 'g', passcode: 'wrong' })).error, /Too many/);

  const friend = await visitor('198.51.100.9');
  assert.equal((await emit(friend, 'join', { roomId: room.id, name: 'friend', passcode: 'open sesame' })).you, 'friend');
});

test('with a CDN client-address header, limits follow it on every route', async (t) => {
  // Like Render: pages come through 3 proxies but WebSockets through 1, so a
  // hop count can't be right for both. Cloudflare's header can be.
  const server = await startServer({
    trustProxy: 3,
    clientIpHeader: 'CF-Connecting-IP',
    limits: { passcode: { count: 1, windowMs: 15 * 60 * 1000 }, rooms: { count: 1, windowMs: 60 * 60 * 1000 } },
  });
  t.after(server.stop);
  const asVisitor = (ip, forged) => ({ 'CF-Connecting-IP': ip, 'X-Forwarded-For': `${forged}, ${ip}` });

  const make = (headers) => fetch(`${server.url}/api/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ passcode: 'open sesame' }),
  });
  const first = await make(asVisitor('203.0.113.7', '192.0.2.1'));
  assert.equal(first.status, 201);
  const room = await first.json();
  assert.equal((await make(asVisitor('203.0.113.7', '192.0.2.2'))).status, 429, 'a forged X-Forwarded-For does not reset the room limit');
  assert.equal((await make(asVisitor('198.51.100.9', '192.0.2.3'))).status, 201, 'another visitor has their own room limit');

  const socketFor = (headers) => {
    const socket = connectClient(server.url, { transports: ['websocket'], forceNew: true, extraHeaders: headers });
    t.after(() => socket.close());
    return new Promise((resolve) => socket.on('connect', () => resolve(socket)));
  };
  const guess = (socket) => emit(socket, 'join', { roomId: room.id, name: 'g', passcode: 'wrong' });
  assert.match((await guess(await socketFor(asVisitor('203.0.113.7', '192.0.2.4')))).error, /not right/);
  assert.match((await guess(await socketFor(asVisitor('203.0.113.7', '192.0.2.5')))).error, /Too many/, 'a forged X-Forwarded-For does not reset passcode guesses');
  assert.match((await guess(await socketFor(asVisitor('198.51.100.9', '192.0.2.6')))).error, /not right/, 'another visitor has their own guesses');
});

test('room info carries the server clock so browsers can correct theirs', async (t) => {
  const now = Date.UTC(2030, 0, 1, 12, 0, 0); // a server clock far from this machine's
  const server = await startServer({ state: new ChatState({ now: () => now }) });
  t.after(server.stop);

  const { body: room } = await createRoom(server.url, { lifetimeHours: 1 });
  assert.equal(room.serverNow, now);
  assert.equal(room.expiresAt - room.serverNow, 60 * 60 * 1000);
  assert.equal((await (await fetch(`${server.url}/api/rooms/${room.id}`)).json()).serverNow, now);

  const socket = await server.client();
  const joined = await emit(socket, 'join', { roomId: room.id, name: 'kai' });
  assert.equal(joined.room.serverNow, now);
  const update = next(socket, 'room');
  await emit(socket, 'extend');
  assert.equal((await update).serverNow, now);
});

test('every response carries the security headers', async (t) => {
  const server = await startServer();
  t.after(server.stop);
  const { body: room } = await createRoom(server.url);
  for (const path of ['/', `/r/${room.id}`, '/room.js', `/api/rooms/${room.id}`, '/healthz']) {
    const res = await fetch(`${server.url}${path}`);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self'(;|$)/, `${path}: only this site's scripts`);
    assert.match(csp, /style-src 'self'(;|$)/, `${path}: no inline styles`);
    assert.match(csp, /frame-ancestors 'none'/, `${path}: can't be framed`);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer', path);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
  }
  // The pages themselves don't rely on anything the policy forbids.
  for (const page of ['/', `/r/${room.id}`]) {
    const html = await (await fetch(`${server.url}${page}`)).text();
    assert.doesNotMatch(html, /<script>|<style|style="|\son[a-z]+=/i, `${page} has no inline scripts, styles or handlers`);
  }
});
