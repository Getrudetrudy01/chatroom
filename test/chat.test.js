'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ChatState,
  sanitizeLifetime,
  sanitizeMessage,
  sanitizeName,
  sanitizeRoomName,
} = require('../src/chat');

test('sanitizeName accepts simple nicknames and strips a leading @', () => {
  assert.equal(sanitizeName(' alice '), 'alice');
  assert.equal(sanitizeName('@bob.smith'), 'bob.smith');
  assert.equal(sanitizeName('has space'), null);
  assert.equal(sanitizeName(''), null);
  assert.equal(sanitizeName('x'.repeat(25)), null);
  assert.equal(sanitizeName(42), null);
});

test('sanitizeRoomName defaults when empty and rejects long names', () => {
  assert.equal(sanitizeRoomName(undefined), 'Pop-up room');
  assert.equal(sanitizeRoomName('   '), 'Pop-up room');
  assert.equal(sanitizeRoomName('  Game   night '), 'Game night');
  assert.equal(sanitizeRoomName('x'.repeat(61)), null);
  assert.equal(sanitizeRoomName({}), null);
});

test('sanitizeLifetime only allows the offered choices', () => {
  assert.equal(sanitizeLifetime(undefined), 6);
  assert.equal(sanitizeLifetime(1), 1);
  assert.equal(sanitizeLifetime('24'), 24);
  assert.equal(sanitizeLifetime(2), null);
  assert.equal(sanitizeLifetime(1000), null);
});

test('sanitizeMessage trims and enforces length', () => {
  assert.equal(sanitizeMessage('  hi  '), 'hi');
  assert.equal(sanitizeMessage('   '), null);
  assert.equal(sanitizeMessage('x'.repeat(1001)), null);
});

test('rooms expire after their lifetime', () => {
  let now = 1_000_000;
  const state = new ChatState({ now: () => now });
  const room = state.createRoom({ name: 'Test', lifetimeHours: 1 });

  assert.equal(state.getRoom(room.id), room);
  now += 60 * 60 * 1000 - 1;
  assert.deepEqual(state.sweepExpired(), []);
  now += 1;
  assert.equal(state.getRoom(room.id), null);
  assert.deepEqual(state.sweepExpired(), [room.id]);
  assert.equal(state.rooms.size, 0);
});

test('room creation is capped', () => {
  const state = new ChatState({ maxRooms: 1 });
  assert.ok(state.createRoom({ name: 'a', lifetimeHours: 1 }));
  assert.equal(state.createRoom({ name: 'b', lifetimeHours: 1 }), null);
});

test('nicknames are unique per room, ignoring case', () => {
  const state = new ChatState();
  const room = state.createRoom({ name: 'x', lifetimeHours: 1 });
  state.join(room.id, 's1', 'Alice');
  assert.equal(state.isNameTaken(room.id, 'alice'), true);
  state.leave(room.id, 's1');
  assert.equal(state.isNameTaken(room.id, 'alice'), false);
});

test('history is capped and message ids increase', () => {
  const state = new ChatState({ historyLimit: 3 });
  const room = state.createRoom({ name: 'x', lifetimeHours: 1 });
  for (let i = 0; i < 5; i++) state.addMessage(room.id, { name: 'a', text: `m${i}` });
  const history = state.history(room.id);
  assert.deepEqual(history.map((m) => m.text), ['m2', 'm3', 'm4']);
  assert.ok(history[0].id < history[2].id);
});
