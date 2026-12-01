import { $, el } from './dom.js';
import { announce } from './announce.js';

/**
 * Shows a toast, and reads it out (urgent ones interrupt). Urgent toasts stay
 * until dismissed; the rest fade after a few seconds. Each action button also
 * dismisses the toast. Returns a function that dismisses it.
 */
export function showToast({ title, text, tone = 'info', actions = [], sticky = tone === 'urgent' }) {
  const toasts = $('toasts');
  const toast = el('div', `toast ${tone}`);
  announce(text ? `${title}. ${text}` : title, { urgent: tone === 'urgent' });
  const mark = el('span', 'toast-icon');
  mark.setAttribute('aria-hidden', 'true');

  const body = el('div', 'toast-body');
  body.append(el('strong', '', title));
  if (text) body.append(el('p', '', text));

  const dismiss = () => {
    toast.classList.add('leaving');
    setTimeout(() => toast.remove(), 200);
  };

  if (actions.length) {
    const row = el('div', 'toast-actions');
    actions.forEach((action, i) => {
      const button = el('button', i === 0 ? 'toast-action' : 'toast-action quiet', action.label);
      button.type = 'button';
      button.addEventListener('click', () => { action.onClick(); dismiss(); });
      row.append(button);
    });
    body.append(row);
  }

  const close = el('button', 'toast-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss');
  close.addEventListener('click', dismiss);

  toast.append(mark, body, close);
  toasts.prepend(toast);
  while (toasts.children.length > 3) toasts.lastElementChild.remove();
  if (!sticky) setTimeout(dismiss, 7000);
  return dismiss;
}

export function toastError(title, text) {
  showToast({ title, text });
}
