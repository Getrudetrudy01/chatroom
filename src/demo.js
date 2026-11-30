'use strict';

const MINUTE = 60 * 1000;
const HOST = 'amara';

/**
 * Creates a room that looks mid-conversation, so someone visiting alone can
 * see what a room is like. Its fuse is already part-burned. Returns the room,
 * or null when the room cap is reached.
 */
function createDemoRoom(state) {
  const now = state.now();
  const room = state.createRoom({ name: 'Friday game night (demo)', lifetimeHours: 1 });
  if (!room) return null;
  // Light it 20 minutes ago, so the fuse shows 40 of 60 minutes left.
  room.createdAt = now - 20 * MINUTE;
  room.opensAt = room.createdAt;
  room.expiresAt = room.opensAt + 60 * MINUTE;
  room.demo = true;

  const say = (name, minutesAgo, fields) => {
    const message = state.addMessage(room.id, { name, memberId: `demo-${name}`, ...fields });
    message.time = now - minutesAgo * MINUTE;
    if (fields.ttl) message.expiresAt = message.time + fields.ttl * 1000;
    return message;
  };

  const plan = say(HOST, 18, { text: 'Okay who is bringing what tonight?' });
  const catan = say(HOST, 17, { text: 'I have Catan and the expansion 🎲' });
  say('jonah', 15, { text: 'Snacks are on me', replyTo: plan.id });
  say('leila', 12, { text: '@jonah get the spicy chips this time please' });
  const poll = say('jonah', 9, { poll: { question: 'What do we play first?', options: ['Catan', 'Codenames', 'Wingspan'] } });
  say(HOST, 4, { text: 'Door code is 4821. This message vanishes in an hour.', ttl: 3600 });

  for (const [name, emoji] of [['jonah', '🎉'], ['leila', '🎉'], ['leila', '👍']]) {
    state.toggleReaction(room.id, catan.id, emoji, `demo-${name}`);
  }
  for (const [name, option] of [[HOST, 0], ['leila', 0], ['jonah', 1]]) {
    state.vote(room.id, poll.id, option, `demo-${name}`);
  }
  return room;
}

/** The scripted hello a visitor gets after joining a demo room. */
function demoWelcome(visitor) {
  return `Welcome @${visitor}! Vote in the poll, react to a message, or tap "+1h" to add time. This room burns out on its own.`;
}

module.exports = { DEMO_HOST: HOST, createDemoRoom, demoWelcome };
