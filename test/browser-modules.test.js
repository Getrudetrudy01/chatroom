'use strict';

// The browser's ES modules that don't need a page, tested directly.
const test = require('node:test');
const assert = require('node:assert/strict');

const MINUTE = 60 * 1000;

test('countdowns round up and switch to seconds near the end', async () => {
  const { formatRemaining, formatUntil, formatBytes, namesOf } = await import('../public/lib/format.js');
  assert.equal(formatRemaining(0), '0m');
  assert.equal(formatRemaining(1), '1m', 'a few seconds left still shows a minute');
  assert.equal(formatRemaining(59 * MINUTE), '59m');
  assert.equal(formatRemaining(125 * MINUTE), '2h 5m');
  assert.equal(formatRemaining(-5000), '0m');
  assert.equal(formatUntil(90 * 1000), '1m 30s');
  assert.equal(formatUntil(5 * 1000), '0m 05s');
  assert.equal(formatUntil(2 * 60 * MINUTE), '2h 0m');
  assert.equal(formatBytes(4096 * 4 / 3), '4 KB');
  assert.equal(namesOf([{ id: 'a', name: 'ana' }, { id: 'b', name: 'bo' }]), 'ana, bo');
});

test('a saved chat lists messages, photos, polls, replies and edits', async () => {
  const { transcript, transcriptFileName } = await import('../public/room/transcript.js');
  const messages = [
    { name: 'ana', time: 1, text: 'Shopping list:\n- milk\n- eggs' },
    { name: 'bo', time: 2, text: 'got it', replyTo: { name: 'ana' }, editedAt: 3 },
    { name: 'ana', time: 3, text: '', imageUrl: '/api/rooms/x/images/3/t' },
    { name: 'bo', time: 4, text: 'nice', imageRemoved: true },
    { name: 'ana', time: 5, text: '', poll: { question: 'Pizza?', options: [{ text: 'yes', votes: [{ id: 'b', name: 'bo' }] }, { text: 'no', votes: [] }] } },
  ];
  const text = transcript('Game night', messages, { savedAt: new Date(0), timeOf: (t) => `t${t}` });
  const lines = text.split('\n');
  assert.equal(lines[0], 'Game night · Pop-up Chat');
  assert.deepEqual(lines.slice(3), [
    '[t1] ana: Shopping list:',
    '    - milk',
    '    - eggs',
    '[t2] bo (replying to ana): got it (edited)',
    '[t3] ana: [photo]',
    '[t4] bo: [photo] nice',
    '[t5] ana: Poll: Pizza?',
    '    - yes: 1 (bo)',
    '    - no: 0',
    '',
  ]);
  assert.equal(transcriptFileName('Friday game night!', new Date('2026-12-01T10:00:00Z')), 'friday-game-night-2026-12-01.txt');
  assert.equal(transcriptFileName('🔥🔥', new Date('2026-12-01T10:00:00Z')), 'chat-2026-12-01.txt');
});
