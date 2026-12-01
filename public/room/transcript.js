import { formatTime, namesOf } from '../lib/format.js';

/**
 * A plain-text copy of the chat. `messages` are the messages shown, in order.
 * Times are formatted with `timeOf` (the browser's locale by default).
 */
export function transcript(roomName, messages, { savedAt = new Date(), timeOf = formatTime } = {}) {
  const lines = [`${roomName} · Pop-up Chat`, `Saved ${savedAt.toLocaleString()}`, ''];
  for (const m of messages) {
    const reply = m.replyTo ? ` (replying to ${m.replyTo.name})` : '';
    let body = m.text || '';
    if (m.imageUrl || m.imageRemoved) body = `[photo]${body ? ` ${body}` : ''}`;
    if (m.poll) {
      const results = m.poll.options.map((o) => `\n    - ${o.text}: ${o.votes.length}${o.votes.length ? ` (${namesOf(o.votes)})` : ''}`);
      body = `Poll: ${m.poll.question}${results.join('')}`;
    }
    // Indent the extra lines of a multi-line message so they sit under it.
    body = body.replace(/\n(?! {4}-)/g, '\n    ');
    lines.push(`[${timeOf(m.time)}] ${m.name}${reply}: ${body}${m.editedAt ? ' (edited)' : ''}`);
  }
  return `${lines.join('\n')}\n`;
}

/** A file name like "game-night-2026-12-01.txt" for a room's transcript. */
export function transcriptFileName(roomName, date = new Date()) {
  const slug = roomName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'chat';
  return `${slug}-${date.toISOString().slice(0, 10)}.txt`;
}

/** Has the browser download `text` as a file. Nothing is sent to the server. */
export function downloadText(fileName, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
