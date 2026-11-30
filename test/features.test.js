'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ChatState, sanitizeImage, sanitizeOpensAt, sanitizePoll } = require('../src/chat');
const { createPreviewer, findUrl, isPrivateAddress, parsePreview } = require('../src/preview');

const HOUR = 60 * 60 * 1000;
const tinyPng = `data:image/png;base64,${'A'.repeat(100)}`;

test('scheduled rooms open later and their fuse starts at opening', () => {
  const now = 1_000_000;
  assert.equal(sanitizeOpensAt(undefined, now), now);
  assert.equal(sanitizeOpensAt(now - 5, now), now);
  assert.equal(sanitizeOpensAt(now + 8 * 24 * HOUR, now), null);

  const state = new ChatState({ now: () => now });
  const room = state.createRoom({ name: 'Later', lifetimeHours: 3, opensAt: now + HOUR });
  assert.equal(state.isOpen(room), false);
  assert.equal(room.expiresAt, now + 4 * HOUR);
});

test('polls validate input and keep one vote per person', () => {
  assert.equal(sanitizePoll({ question: 'Q?', options: ['a'] }), null);
  assert.equal(sanitizePoll({ question: 'Q?', options: ['a', 'A'] }), null);
  assert.deepEqual(sanitizePoll({ question: ' Q? ', options: [' a ', 'b', ''] }), { question: 'Q?', options: ['a', 'b'] });

  const state = new ChatState();
  const room = state.createRoom({ name: 'x', lifetimeHours: 1 });
  const poll = state.addMessage(room.id, { name: 'ana', poll: { question: 'Food?', options: ['Pizza', 'Tacos'] } });
  state.vote(room.id, poll.id, 0, 'ana');
  state.vote(room.id, poll.id, 1, 'ana');
  assert.deepEqual(poll.poll.options.map((o) => o.votes), [[], ['ana']]);
  state.vote(room.id, poll.id, 1, 'ana');
  assert.deepEqual(poll.poll.options.map((o) => o.votes), [[], []]);
  assert.equal(state.vote(room.id, poll.id, 5, 'ana'), null);
});

test('only authors edit and delete, the host can delete anything', () => {
  const state = new ChatState();
  const room = state.createRoom({ name: 'x', lifetimeHours: 1 });
  const message = state.addMessage(room.id, { name: 'ana', memberId: 'm1', text: 'helo' });

  assert.equal(state.editMessage(room.id, message.id, 'm2', 'hijack'), null);
  assert.equal(state.editMessage(room.id, message.id, 'm1', 'hello').text, 'hello');
  assert.ok(message.editedAt);
  assert.equal(state.deleteMessage(room.id, message.id, 'm2'), false);
  assert.equal(state.deleteMessage(room.id, message.id, 'm2', { asHost: true }), true);
  assert.equal(state.history(room.id).length, 0);
});

test('disappearing messages are swept when their time is up', () => {
  let now = 0;
  const state = new ChatState({ now: () => now });
  const room = state.createRoom({ name: 'x', lifetimeHours: 1 });
  const brief = state.addMessage(room.id, { name: 'a', text: 'gone soon', ttl: 60 });
  state.addMessage(room.id, { name: 'a', text: 'stays' });

  now += 59_000;
  assert.deepEqual(state.sweepExpiredMessages(), []);
  now += 1_000;
  assert.deepEqual(state.sweepExpiredMessages(), [{ roomId: room.id, ids: [brief.id] }]);
  assert.deepEqual(state.history(room.id).map((m) => m.text), ['stays']);
});

test('images are validated and dropped oldest-first when a room fills up', () => {
  assert.equal(sanitizeImage('data:image/svg+xml;base64,AAAA'), null);
  assert.equal(sanitizeImage('javascript:alert(1)'), null);
  assert.equal(sanitizeImage(tinyPng), tinyPng);

  const state = new ChatState();
  const room = state.createRoom({ name: 'x', lifetimeHours: 1 });
  const big = `data:image/png;base64,${'A'.repeat(1_900_000)}`;
  const messages = [];
  for (let i = 0; i < 8; i++) messages.push(state.addMessage(room.id, { name: 'a', image: big }));
  assert.equal(messages[0].image, null);
  assert.equal(messages[0].imageRemoved, true);
  assert.ok(messages[7].image);
  assert.ok(room.imageBytes <= 12_000_000);
  state.closeRoom(room.id);
  assert.equal(state.imageBytes, 0);
});

test('mutes and removals follow the person across nickname and browser', () => {
  const state = new ChatState();
  const room = state.createRoom({ name: 'x', lifetimeHours: 1 });
  state.join(room.id, 's1', 'troll', 'browser-1');
  state.setMuted(room.id, 'troll', true);
  assert.equal(state.isMuted(room.id, state.getMember(room.id, 's1')), true);

  // Renaming doesn't escape a mute.
  state.rename(room.id, 's1', 'angel');
  assert.equal(state.isMuted(room.id, state.getMember(room.id, 's1')), true);

  state.ban(room.id, 'angel');
  assert.equal(state.isBanned(room.id, 'someone-else', 'browser-1'), true);
  assert.equal(state.isBanned(room.id, 'angel', 'browser-9'), true);
  assert.equal(state.isBanned(room.id, 'friend', 'browser-9'), false);
});

test('renaming carries reactions and votes along', () => {
  const state = new ChatState();
  const room = state.createRoom({ name: 'x', lifetimeHours: 1 });
  const ana = state.join(room.id, 's1', 'ana', 'b1');
  const message = state.addMessage(room.id, { name: 'bo', text: 'hi' });
  state.toggleReaction(room.id, message.id, '👍', ana.memberId);
  const { from, touched } = state.rename(room.id, 's1', 'anna');
  assert.equal(from, 'ana');
  assert.deepEqual(touched, [message.id]);
  assert.deepEqual(state.reactionsView(room.id, message), { '👍': [{ id: ana.memberId, name: 'anna' }] });
  state.join(room.id, 's2', 'bo', 'b2');
  assert.match(state.rename(room.id, 's1', 'BO').error, /already here/);
});

test('votes and reactions belong to people, not nicknames', () => {
  const state = new ChatState();
  const room = state.createRoom({ name: 'x', lifetimeHours: 1 });
  const poll = state.addMessage(room.id, { name: 'host', poll: { question: 'Q?', options: ['yes', 'no'] } });

  // Someone votes, leaves, and comes back from the same browser under a new name.
  const sam = state.join(room.id, 's1', 'sam', 'browser-1');
  state.vote(room.id, poll.id, 0, sam.memberId);
  state.toggleReaction(room.id, poll.id, '👍', sam.memberId);
  state.leave(room.id, 's1');
  const again = state.join(room.id, 's2', 'samuel', 'browser-1');
  assert.equal(again.memberId, sam.memberId, 'same browser, same person');
  state.vote(room.id, poll.id, 1, again.memberId);
  const votes = state.pollView(room.id, poll).options.map((o) => o.votes);
  assert.deepEqual(votes, [[], [{ id: sam.memberId, name: 'samuel' }]], 'still one vote, under the new name');
  state.leave(room.id, 's2');

  // A stranger who takes the old nickname doesn't inherit anything.
  const stranger = state.join(room.id, 's3', 'samuel', 'browser-2');
  assert.notEqual(stranger.memberId, sam.memberId);
  assert.deepEqual(state.toggleReaction(room.id, poll.id, '👍', stranger.memberId).reactions['👍'], [sam.memberId, stranger.memberId],
    "toggling adds the stranger's own reaction instead of removing sam's");
  state.vote(room.id, poll.id, 1, stranger.memberId);
  assert.equal(state.pollView(room.id, poll).options[1].votes.length, 2, 'the stranger gets their own vote');
});

test('a version 1 snapshot keeps its reactions and votes under the same names', () => {
  const later = new ChatState();
  const restored = later.restore({
    version: 1,
    nextMessageId: 3,
    rooms: [{
      id: 'old', name: 'Old', createdAt: Date.now(), opensAt: Date.now(), expiresAt: Date.now() + 60 * 60 * 1000,
      passcodeHash: null, memberIds: [], muted: [], banned: [],
      history: [
        { id: 1, name: 'ana', by: 'm-ana', text: 'hi', time: Date.now(), reactions: { '👍': ['bo', 'ana'] } },
        { id: 2, name: 'bo', by: 'm-bo', text: '', time: Date.now(), reactions: {}, poll: { question: 'Q?', options: [{ text: 'a', votes: ['ana'] }, { text: 'b', votes: [] }] } },
      ],
    }],
  });
  assert.equal(restored, 1);
  const [hi, poll] = later.history('old');
  assert.deepEqual(hi.reactions['👍'].map((p) => p.name), ['bo', 'ana']);
  assert.deepEqual(poll.poll.options[0].votes.map((p) => p.name), ['ana']);
  // Snapshots are now written as version 2 and round-trip.
  const roundTrip = new ChatState();
  assert.equal(roundTrip.restore(JSON.parse(JSON.stringify(later.snapshot()))), 1);
  assert.deepEqual(roundTrip.history('old'), later.history('old'));
});

test('a snapshot brings rooms back without their members, and skips expired ones', () => {
  let now = 0;
  const before = new ChatState({ now: () => now });
  const room = before.createRoom({ name: 'keep', lifetimeHours: 6, passcode: 'secret' });
  before.createRoom({ name: 'short', lifetimeHours: 1 });
  before.join(room.id, 's1', 'ana', 'b1');
  before.addMessage(room.id, { name: 'ana', text: 'hi', image: tinyPng });
  const saved = JSON.parse(JSON.stringify(before.snapshot()));

  now += 2 * HOUR;
  const after = new ChatState({ now: () => now });
  assert.equal(after.restore(saved), 1);
  const back = after.getRoom(room.id);
  assert.equal(back.members.size, 0);
  assert.equal(after.checkPasscode(room.id, 'secret'), true);
  assert.equal(after.checkPasscode(room.id, 'nope'), false);
  assert.equal(after.imageBytes, tinyPng.length);
  // Same browser, same author id, so they can still edit their messages.
  assert.equal(after.join(room.id, 's9', 'ana', 'b1').memberId, before.getRoom(room.id).memberIds.get('b1'));
  assert.ok(after.addMessage(room.id, { name: 'x', text: 'y' }).id > saved.nextMessageId - 1);
});

test('link previews refuse private addresses and parse page metadata', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.10', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);

  assert.equal(findUrl('see https://example.com/page). ok'), 'https://example.com/page');
  assert.equal(findUrl('no links here'), null);

  const html = `<html><head><title>Fallback</title>
    <meta property="og:title" content="Tom &amp; Jerry">
    <meta name="description" content="A classic.">
    <meta property="og:image" content="/cover.png">
    <meta property="og:site_name" content="Cartoons"></head></html>`;
  assert.deepEqual(parsePreview(html, 'https://example.com/tj'), {
    url: 'https://example.com/tj',
    title: 'Tom & Jerry',
    description: 'A classic.',
    site: 'Cartoons',
    image: 'https://example.com/cover.png',
  });
  assert.equal(parsePreview('<html></html>', 'https://example.com'), null);
  assert.equal(parsePreview('<title>x</title><meta property="og:image" content="http://insecure/i.png">', 'https://e.com').image, null);

  let fetches = 0;
  const previewer = createPreviewer({ fetchPage: async (url) => { fetches += 1; return { html, url }; } });
  await previewer('https://example.com/tj');
  await previewer('https://example.com/tj');
  assert.equal(fetches, 1);
});
