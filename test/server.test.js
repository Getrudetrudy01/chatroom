'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connectClient } = require('socket.io-client');
const { createChatServer } = require('../src/server');
const { ChatState } = require('../src/chat');

async function startServer(options) {
  const server = createChatServer(options);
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
  assert.deepEqual(joined.members, ['alice']);
  assert.deepEqual((await emit(alice, 'message', { text: 'hello' })).ok, true);

  const bob = await server.client();
  const aliceSeesJoin = next(alice, 'system');
  const bobJoined = await emit(bob, 'join', { roomId: room.id, name: 'bob' });
  assert.deepEqual(bobJoined.history.map((m) => m.text), ['hello']);
  assert.deepEqual(bobJoined.members, ['alice', 'bob']);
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
