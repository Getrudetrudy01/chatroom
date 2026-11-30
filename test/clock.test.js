'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { serverClock } = require('../public/clock');

const MINUTE = 60 * 1000;

test('the browser clock is corrected to the server clock', (t) => {
  let local = 1_000_000;
  t.mock.method(Date, 'now', () => local);

  // This device runs 5 minutes fast: the server says it is earlier.
  serverClock.sync(local - 5 * MINUTE);
  assert.equal(serverClock.offset(), -5 * MINUTE);
  assert.equal(serverClock.now(), local - 5 * MINUTE);

  // A room with 3 minutes left by the server is not over, even though the
  // device's own clock says it ended 2 minutes ago.
  const expiresAt = serverClock.now() + 3 * MINUTE;
  assert.ok(expiresAt < local, 'by the device clock it looks expired');
  assert.ok(expiresAt - serverClock.now() > 0, 'by the server clock it is still burning');

  // The correction keeps applying as local time moves on.
  local += 2 * MINUTE;
  assert.equal(expiresAt - serverClock.now(), 1 * MINUTE);
});

test('the round trip is split so slow replies do not skew the estimate', (t) => {
  let local = 5_000_000;
  t.mock.method(Date, 'now', () => local);
  const sentAt = local;
  local += 2000; // a 2 second round trip; the server read its clock about halfway
  serverClock.sync(sentAt + 1000 + 30_000, sentAt); // server is 30 seconds ahead
  assert.equal(serverClock.offset(), 30_000);
});

test('replies without a server time are ignored', (t) => {
  t.mock.method(Date, 'now', () => 0);
  serverClock.sync(42_000);
  serverClock.sync(undefined);
  serverClock.sync(Number.NaN);
  assert.equal(serverClock.offset(), 42_000);
});
