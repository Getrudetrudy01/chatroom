# Pop-up Chat

Chat rooms with a fuse. Start a room for anything, share the link, and let it burn out when you're done. No accounts, nothing kept.

**[Try it live →](https://chat-with-a-fuse.onrender.com)** Click **Try a demo room** to land in a conversation that's already going. It runs on a free plan, so the first visit after a quiet spell can take about a minute to wake up.

![The last seconds of a room: the fuse burns out while people chat, then the room vanishes](docs/fuse.gif)

| | |
|---|---|
| ![Home page: "Chat rooms with a fuse."](docs/home.png) | ![A room with a reply, a poll, a disappearing message and a welcome](docs/room.png) |
| ![The same room in dark mode](docs/room-dark.png) | <img src="docs/mobile.png" alt="The room on a phone" width="260"> |

**Under the hood:** Node.js, Express and Socket.IO with plain HTML, CSS and JavaScript (no framework). No database: rooms live in memory and survive restarts through a snapshot that is deleted as soon as it's loaded. Link previews are protected against server-side request forgery. 51 automated tests.

## Features

**Rooms**
- **Demo room:** one click opens a room already mid-conversation, with a poll, reactions and a welcome message, so a solo visitor can see everything. Limited to 6 per visitor per hour.
- **Pop-up rooms:** create a room and pick how long it lives (1–24 hours). A fuse along the top burns down as time runs out. When it does, the room and every message in it are deleted.
- **Scheduled rooms:** pick a start time up to a week ahead. The link works straight away and shows a countdown until the room opens.
- **Burn-down warnings:** toasts at 1 hour, 10 minutes and 1 minute left, plus a 🔥 countdown in the tab title near the end.
- **Add an hour:** anyone can extend the fuse, up to 24 hours from when the room opened.
- **Passcodes:** optional. The server only stores a hash. The invite link doesn't include it.
- **Invite by QR code or link.**
- **Save a copy:** download the chat as a text file before it burns out. The download happens in your browser; the server keeps nothing.

**Chatting**
- Live messages, typing indicators, and who's here (people with the tab in the background show as "away").
- Multi-line messages: Shift+Enter adds a line on a computer (Enter sends); on a phone, Enter adds a line and the send button sends.
- @mentions with autocomplete, replies with quotes, emoji reactions.
- **Photos:** attach, paste or drag in an image. It's shrunk in the browser before sending and kept in memory only.
- **Polls** with live results.
- **Disappearing messages:** an optional timer of 1 minute or 1 hour per message.
- **Link previews:** title, description and image for the first link in a message.
- Edit and delete your own messages (press ↑ in an empty box to edit your last one).
- Change your nickname without leaving.
- Catch up after being away: a "new since your last visit" divider, an unread count in the tab title, and a ping and desktop notification when you're mentioned or replied to.

**Hosting a room** (whoever created it, from the same browser)
- Mute or remove people. Removed people can't rejoin under another nickname from the same browser.
- Delete any message.
- End the room early for everyone.

**Your rooms:** the home page lists rooms this browser has joined that are still burning. This list is kept only in your browser.

## Running it

Requires Node.js 18 or newer.

```bash
npm install
npm start          # http://localhost:3000
npm run dev        # restarts on file changes
npm test
```

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `SNAPSHOT_FILE` | `.data/rooms.json` | Where live rooms are saved during a restart (see below) |
| `IMAGE_BUDGET_MB` | `200` | Memory set aside for photos across all rooms |
| `TRUST_PROXY` | off | Set to `1` (or a hop count) behind a load balancer so invite links and QR codes use the public URL |
| `CLIENT_IP_HEADER` | off | A header your CDN sets to the visitor's address (e.g. `cf-connecting-ip`). Rate limits use it on every route. Only set it if the CDN overwrites that header, or visitors could forge it |
| `SHOW_PROXY_CHAIN` | off | Set to `1` to see what the app receives from proxies, at `/debug/proxy-chain` and the `debug:proxy-chain` socket event. Turn it off afterwards |

### Restarts

Rooms live in memory. On a normal shutdown (`SIGTERM` or Ctrl+C) the server writes all live rooms to `SNAPSHOT_FILE`, readable only by its owner. On startup it loads them and **deletes the file straight away**. People's browsers reconnect and rejoin on their own.

What this doesn't cover:
- **Crashes and `kill -9`:** rooms are lost, because nothing is written ahead of time.
- **Hosts without a persistent disk:** the snapshot is lost with the container, so mount a volume (the Docker image uses `/data`).
- **Messages on disk:** they are written to disk for the few seconds of a restart. If that's not acceptable, point `SNAPSHOT_FILE` at a path that can't be written and restarts will simply clear rooms.

## Deploying

The app needs a server that keeps WebSocket connections open, so serverless hosts aren't a good fit. Render, Fly.io and Railway all work. Run a **single instance**, because rooms live in that one process's memory.

### Render (live at https://chat-with-a-fuse.onrender.com)

[render.yaml](render.yaml) is a Render Blueprint for one free web service in Frankfurt. In the Render dashboard choose **New → Blueprint**, pick this repository, and Render deploys every push to `main`.

What the free plan means for rooms:
- **Sleep clears rooms.** The service sleeps after 15 minutes without traffic and takes about a minute to wake. There's no persistent disk on the free plan, so rooms (and the restart snapshot) don't survive a sleep, a restart or a redeploy.
- **Visitor addresses:** rate limits need each visitor's real address. On Render, page requests come through three proxies (Cloudflare, a load balancer and a local proxy) but WebSocket connections through one, so no single `TRUST_PROXY` count fits both. The Blueprint sets `TRUST_PROXY=3` (for https invite links) and `CLIENT_IP_HEADER=cf-connecting-ip`, which Cloudflare sets on every route and won't let visitors set themselves.
- **Env var changes in render.yaml** may not apply to an existing service on their own. Set them under the service's **Environment** tab, or run a manual Blueprint sync.

### Fly.io

[fly.toml](fly.toml) runs one 512 MB machine in Frankfurt with a 1 GB encrypted volume at `/data`, so rooms survive the machine stopping when idle. Fly no longer has a free plan for new usage.

```bash
fly deploy --remote-only --depot=false   # --depot=false: the default builder's TLS fails on this network
fly logs
```

### Docker

With Docker:

```bash
docker build -t popup-chat .
docker run -p 3000:3000 -v popup-data:/data -e TRUST_PROXY=1 popup-chat
```

- **Health check:** `GET /healthz`.
- **HTTPS:** serve the app over HTTPS. Browsers only allow desktop notifications on secure pages, and the clipboard button needs it on most phones.

## Security notes

- **Link previews** are fetched by the server. To stop the server being used to reach internal services, it refuses loopback, private, link-local and other non-public addresses. It checks every DNS answer and every redirect, and only uses ports 80 and 443. It also caps each fetch at 4 seconds and 512 KB. Preview images are https only and load with `no-referrer`. They load from the linked site, so that site can see the viewer's IP address.
- **Photos** must be PNG, JPEG, WebP or GIF data URLs of up to about 1.5 MB. Each room keeps at most about 9 MB of photos, dropping the oldest first, and there's an overall cap across all rooms.
- **Abuse limits:** each person can do 10 things per 10 seconds (messages, reactions, votes and so on). Each visitor can start 10 rooms an hour; at most 500 rooms can be open and 100 scheduled at once, counted separately so rooms booked ahead can't crowd out rooms people want now. Each visitor gets 5 wrong passcodes per room every 15 minutes (reconnecting doesn't reset this). Typing signals and away/back updates are throttled too. Limits are per visitor address, so set `TRUST_PROXY` (or `CLIENT_IP_HEADER`) correctly behind a load balancer or CDN.
- **Host key:** a random secret given only to the room's creator and kept in their browser's storage. Clearing site data means they can no longer moderate or end the room.
- **No third-party requests:** fonts are served by the app itself (`public/fonts`, SIL Open Font License), so opening a page doesn't send visitors' addresses to Google or anyone else. The one exception is link-preview images, which load from the linked site.

## Project layout

```
src/
  demo.js      The pre-filled demo room
  chat.js      Room state: rooms, members, history, polls, photos, moderation, snapshots
  preview.js   Link previews with SSRF protection
  server.js    Express routes + Socket.IO events
  index.js     Entry point: startup, snapshot restore, graceful shutdown
public/                 Plain HTML, CSS and ES modules; no build step
  index.html, home.js   Create-a-room page and "your rooms"
  room.html, room.js    Chat room: room state, messages, connection, composer
  room/                 Room page pieces: dialogs, toasts, announcements, photos, saved copies, sound
  lib/                  Shared by both pages: storage, formatting, "your rooms" list
  clock.js              Corrects countdowns for devices whose clock is off
  theme.js              Light/dark toggle
  style.css             Styles
  fonts/                Self-hosted fonts and their licences
test/                   Unit and end-to-end tests (node:test)
```

### HTTP API

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/demo` | Create a pre-filled demo room (6 per visitor per hour) |
| `POST` | `/api/rooms` | Create a room. Body: `{ name?, lifetimeHours?, passcode?, opensAt? }`. Returns room info plus the `hostKey` |
| `GET` | `/api/rooms/:id` | Room info, or 404 if it doesn't exist or has expired |
| `GET` | `/api/rooms/:id/qr.svg` | QR code for the invite link |
| `GET` | `/r/:id` | The room page |
| `GET` | `/healthz` | `{ ok, rooms }` |

### Socket.IO events

Client → server events take an acknowledgement callback, which receives `{ ok, ... }` or `{ error }`.

| Event | Payload |
|---|---|
| `join` | `{ roomId, name, passcode?, clientId?, hostKey? }` returns `{ room, you, memberId, host, muted, history, members }` |
| `message` | `{ text?, image?, replyTo?, ttl? }` (`ttl` is 60 or 3600 seconds) |
| `edit` / `delete` | `{ id, text }` / `{ id }` |
| `poll` / `vote` | `{ question, options }` / `{ id, option }` |
| `react` | `{ messageId, emoji }` |
| `extend` | adds an hour |
| `rename` | `{ name }` |
| `presence` | `{ away }` |
| `typing` | `true` / `false` |
| `moderate` | host only: `{ name, action: 'mute' \| 'unmute' \| 'remove' }` |
| `close` | host only: ends the room |

Server → client: `message`, `edited`, `removed` (`{ ids }`), `poll`, `preview`, `reactions`, `members` (`[{ name, away, muted }]`), `room`, `system`, `typing`, `muted`, `removed-from-room`, `replaced` (opened in another tab), `closed` (`{ by }`) and `expired`.

## Roadmap

- **Optional AI helper:** "catch me up" summaries and `@ai` questions in the room. It will be off unless an API key is configured, so the core app never depends on it.
