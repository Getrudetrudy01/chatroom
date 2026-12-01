/**
 * Modal dialogs that stack. While one is open, everything else on the page
 * is inert, so Tab can't wander behind it and screen readers don't read it.
 * Closing a dialog gives focus back to whatever had it before.
 */

// Open dialogs, innermost last, each with what had focus before it opened.
const openLayers = [];
// The announcement regions stay live so they're still heard over a dialog.
const ANNOUNCERS = new Set(['announce', 'announce-urgent']);
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const isVisible = (node) => Boolean(node) && !node.closest('[hidden]');
const firstFocusable = (root) => [...root.querySelectorAll(FOCUSABLE)].find(isVisible);

function updateInert() {
  const top = topDialog();
  for (const child of document.body.children) {
    if (child.tagName === 'SCRIPT' || ANNOUNCERS.has(child.id)) continue;
    child.inert = Boolean(top) && child !== top;
  }
}

/** The dialog on top, or undefined when none is open. */
export function topDialog() {
  return openLayers.at(-1)?.dialog;
}

/** Shows a dialog on top of anything already open, and moves focus into it. */
export function openDialog(dialog, focusTarget = dialog.querySelector('[data-close]')) {
  if (!openLayers.some((layer) => layer.dialog === dialog)) {
    openLayers.push({ dialog, returnTo: document.activeElement });
  }
  dialog.hidden = false;
  updateInert();
  (isVisible(focusTarget) ? focusTarget : firstFocusable(dialog))?.focus();
}

/**
 * Hides a dialog and gives focus back to whatever had it before the dialog
 * opened, if that's still there, or else to the next dialog down, or else to
 * the message box.
 */
export function closeDialog(dialog, { restoreFocus = true } = {}) {
  dialog.hidden = true;
  const index = openLayers.findIndex((layer) => layer.dialog === dialog);
  if (index === -1) return;
  const [{ returnTo }] = openLayers.splice(index, 1);
  updateInert();
  if (!restoreFocus) return;
  const input = document.getElementById('message-input');
  if (returnTo?.isConnected && isVisible(returnTo) && !returnTo.disabled && !returnTo.closest('[inert]')) {
    returnTo.focus();
  } else if (topDialog()) {
    firstFocusable(topDialog())?.focus();
  } else if (input && !input.disabled) {
    input.focus();
  }
}

export function closeAllDialogs() {
  for (const { dialog } of [...openLayers]) closeDialog(dialog, { restoreFocus: false });
}
