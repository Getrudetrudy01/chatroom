# Pop-up Chat

Start a chat room for anything, share the link, and let it vanish when you're done. No accounts, nothing kept.

## Features

- **Pop-up rooms:** create a room in one click and pick how long it lives (1–24 hours). When time runs out, the room and every message in it are deleted and everyone is shown a "this room has vanished" screen.
- **Invite by link:** anyone with the link can join with a nickname. Nicknames are unique within a room.
- **Live chat:** messages, join/leave notices, a "who's here" list and typing indicators, all in real time.
- **Catch up without scrolling:** coming back to a room shows a "N new since your last visit" divider. A "jump to latest" button appears when you've scrolled up, and the tab title counts unread messages.
- **@mentions:** `@name` is highlighted, and messages that mention you get a marker.
- **Basic protection:** input validation, a per-user message rate limit, and a cap on the number of open rooms.

Everything lives in memory, so restarting the server clears all rooms. That's by design for pop-up rooms.

## Running it

Requires Node.js 18 or newer.

```bash
npm install
npm start          # http://localhost:3000 (set PORT to change)
npm run dev        # restarts on file changes
npm test
```

## Project layout

```
src/
  chat.js     Room state: creation, expiry, members, history, input validation
  server.js   Express routes + Socket.IO events
  index.js    Entry point
public/
  index.html, home.js   Create-a-room page
  room.html, room.js    Chat room page
  style.css             Styles (light and dark mode)
test/                   Unit and end-to-end tests (node:test)
```

### HTTP API

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/rooms` | Create a room. Body: `{ name?, lifetimeHours? }` (1, 3, 6, 12 or 24; default 6) |
| `GET` | `/api/rooms/:id` | Room info, or 404 if it doesn't exist or has expired |
| `GET` | `/r/:id` | The room page |

### Socket.IO events

| Direction | Event | Payload |
|---|---|---|
| client → server | `join` | `{ roomId, name }`, acknowledged with `{ room, you, history, members }` or `{ error }` |
| client → server | `message` | `{ text }`, acknowledged with `{ ok, id }` or `{ error }` |
| client → server | `typing` | `true` / `false` |
| server → client | `message` | `{ id, name, text, time }` |
| server → client | `system` | `{ text, time }` (joins and leaves) |
| server → client | `members` | sorted list of nicknames |
| server → client | `typing` | `{ name, typing }` |
| server → client | `expired` | the room's time is up |

## Roadmap

- **Optional AI helper:** "catch me up" summaries and `@ai` questions in the room. It will be off unless an API key is configured, so the core app never depends on it.
