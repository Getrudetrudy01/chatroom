import { $, el } from './dom.js';

/**
 * Reads a short line out to screen readers. Only new messages and room
 * events go through here; reaction counts, poll tallies and typing are left
 * on the page without being announced, so they don't drown out the chat.
 */
export function announce(text, { urgent = false } = {}) {
  if (!text) return;
  const region = $(urgent ? 'announce-urgent' : 'announce');
  region.append(el('p', '', text));
  while (region.children.length > 5) region.firstElementChild.remove();
}

/** How a new message is read out. */
export function spokenMessage(message) {
  if (message.poll) return `${message.name} started a poll: ${message.poll.question}`;
  const who = message.replyTo ? `${message.name}, replying to ${message.replyTo.name}` : message.name;
  if (message.imageUrl) return `${who} sent a photo${message.text ? `: ${message.text}` : ''}`;
  return `${who}: ${message.text}`;
}
