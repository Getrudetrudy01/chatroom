'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ChatState } = require('./chat');
const { createChatServer } = require('./server');

const port = Number(process.env.PORT) || 3000;
// Where live rooms are parked while the server restarts. Point this at a
// persistent disk when deploying, or restarts will still clear every room.
const snapshotFile = process.env.SNAPSHOT_FILE || path.join(__dirname, '..', '.data', 'rooms.json');
// Photos are held in memory, so cap them to fit the machine (in MB).
const imageBudgetMb = Number(process.env.IMAGE_BUDGET_MB) || 200;
const trustProxy = process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : false;
// A header the CDN in front sets to the visitor's address, e.g. cf-connecting-ip.
const clientIpHeader = process.env.CLIENT_IP_HEADER || null;

/** Loads rooms saved by the last graceful shutdown, then deletes the file. */
function restoreRooms(state) {
  let raw;
  try {
    raw = fs.readFileSync(snapshotFile, 'utf8');
  } catch {
    return; // no snapshot: a fresh start
  }
  try {
    const restored = state.restore(JSON.parse(raw));
    console.log(`Restored ${restored} room${restored === 1 ? '' : 's'} from the last restart`);
  } catch (err) {
    console.error('Could not read the room snapshot, starting empty:', err.message);
  }
  // Rooms are back in memory; don't leave messages sitting on disk.
  fs.rmSync(snapshotFile, { force: true });
}

function saveRooms(state) {
  state.sweepExpired();
  if (state.rooms.size === 0) return;
  fs.mkdirSync(path.dirname(snapshotFile), { recursive: true });
  fs.writeFileSync(snapshotFile, JSON.stringify(state.snapshot()), { mode: 0o600 });
  console.log(`Saved ${state.rooms.size} room${state.rooms.size === 1 ? '' : 's'} for the restart`);
}

const state = new ChatState({ imageBudget: imageBudgetMb * 1_000_000 });
restoreRooms(state);
const server = createChatServer({ state, trustProxy, clientIpHeader });

server.httpServer.listen(port, () => {
  console.log(`Chatroom running at http://localhost:${port}`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  try {
    saveRooms(state);
  } catch (err) {
    console.error('Could not save rooms:', err.message);
  }
  // Clients see a normal disconnect and rejoin when the server is back.
  server.close().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
