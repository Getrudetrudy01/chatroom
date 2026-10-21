'use strict';

const form = document.getElementById('create-form');
const errorEl = document.getElementById('create-error');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorEl.hidden = true;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: document.getElementById('room-name').value,
        lifetimeHours: Number(document.getElementById('room-lifetime').value),
      }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Could not create the room.');
    window.location.href = `/r/${body.id}`;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
    button.disabled = false;
  }
});
