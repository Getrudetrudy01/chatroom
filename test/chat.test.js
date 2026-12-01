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

test('sanitizeMessage keeps line breaks but not walls of blank lines', () => {
  assert.equal(sanitizeMessage('shopping:\n- milk\n- eggs'), 'shopping:\n- milk\n- eggs');
  assert.equal(sanitizeMessage('windows\r\nline\rends'), 'windows\nline\nends');
  assert.equal(sanitizeMessage('a\n\n\n\n\n\nb'), 'a\n\nb', 'blank runs shrink to one blank line');
  assert.equal(sanitizeMessage('a   \n  \n\n\nb'), 'a\n\nb', 'lines of spaces count as blank');
  assert.equal(sanitizeMessage(Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')).split('\n').length, 30);
  assert.equal(sanitizeMessage(Array.from({ length: 31 }, (_, i) => `line ${i}`).join('\n')), null, 'at most 30 lines');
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

test('scheduled rooms have their own cap and leave open slots free', () => {
  let now = 1_000_000;
  const HOUR = 60 * 60 * 1000;
  const state = new ChatState({ maxRooms: 2, maxScheduled: 2, now: () => now });

  // Booking rooms days ahead fills only the scheduled slots...
  assert.ok(state.createRoom({ name: 'later 1', lifetimeHours: 1, opensAt: now + 48 * HOUR }));
  assert.ok(state.createRoom({ name: 'later 2', lifetimeHours: 1, opensAt: now + 72 * HOUR }));
  assert.equal(state.createRoom({ name: 'later 3', lifetimeHours: 1, opensAt: now + HOUR }), null);
  assert.deepEqual(state.roomCounts(), { open: 0, scheduled: 2 });

  // ...so rooms people want right now can still be made.
  assert.ok(state.createRoom({ name: 'now 1', lifetimeHours: 6 }));
  assert.ok(state.createRoom({ name: 'now 2', lifetimeHours: 6 }));
  assert.equal(state.createRoom({ name: 'now 3', lifetimeHours: 6 }), null);

  // Once a scheduled room opens it counts as open, freeing its scheduled slot.
  // (At 48.5 hours "later 1" is half way through its hour; the 6-hour rooms are gone.)
  now += 48.5 * HOUR;
  state.sweepExpired();
  assert.deepEqual(state.roomCounts(), { open: 1, scheduled: 1 });
  assert.ok(state.createRoom({ name: 'later 4', lifetimeHours: 1, opensAt: now + HOUR }));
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

test('rooms can be extended an hour at a time, up to 24 hours', () => {
  const state = new ChatState({ now: () => 0 });
  const room = state.createRoom({ name: 'x', lifetimeHours: 12 });
  const hour = 60 * 60 * 1000;

  assert.equal(state.extendRoom(room.id).expiresAt, 13 * hour);
  for (let i = 0; i < 11; i++) state.extendRoom(room.id);
  assert.equal(room.expiresAt, 24 * hour);
  assert.equal(state.extendRoom(room.id), null);
});

test('reactions toggle per person and reject unknown emoji', () => {
  const state = new ChatState();
  const room = state.createRoom({ name: 'x', lifetimeHours: 1 });
  const message = state.addMessage(room.id, { name: 'a', text: 'hi' });

  state.toggleReaction(room.id, message.id, '👍', 'a');
  state.toggleReaction(room.id, message.id, '👍', 'b');
  assert.deepEqual(message.reactions, { '👍': ['a', 'b'] });
  state.toggleReaction(room.id, message.id, '👍', 'a');
  state.toggleReaction(room.id, message.id, '👍', 'b');
  assert.deepEqual(message.reactions, {});
  assert.equal(state.toggleReaction(room.id, message.id, '💩', 'a'), null);
  assert.equal(state.toggleReaction(room.id, 999, '👍', 'a'), null);
});
