/**
 * A soft two-note ping, made on the fly so there's no sound file to load.
 * Browsers only allow audio after the person has clicked something, so call
 * enableSound() from a click (joining the room) before playPing() can work.
 */
let audio = null;

export function enableSound() {
  try { audio ??= new (window.AudioContext || window.webkitAudioContext)(); } catch { /* no sound */ }
}

export function playPing() {
  if (!audio) return;
  const now = audio.currentTime;
  for (const [i, freq] of [880, 1320].entries()) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, now + i * 0.12);
    gain.gain.linearRampToValueAtTime(0.15, now + i * 0.12 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.12 + 0.3);
    osc.connect(gain).connect(audio.destination);
    osc.start(now + i * 0.12);
    osc.stop(now + i * 0.12 + 0.32);
  }
}
