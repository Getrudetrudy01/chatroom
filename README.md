# Pop-up Chat

Chat rooms with a fuse. Start a room, share the link, and when time runs out the room and every message in it are gone. No accounts, nothing kept.

**[Try it live →](https://chat-with-a-fuse.onrender.com)** and click **Try a demo room** to land in a conversation that's already going. It runs on a free plan, so the first visit after a quiet spell can take about a minute to wake up.

![The last seconds of a room: the fuse burns out while people chat, then the room vanishes](docs/fuse.gif)

| | |
|---|---|
| ![Home page: "Chat rooms with a fuse."](docs/home.png) | ![A room with a reply, a poll, a disappearing message and a welcome](docs/room.png) |
| ![The same room in dark mode](docs/room-dark.png) | <img src="docs/mobile.png" alt="The room on a phone" width="260"> |

## Features

- **Rooms with a fuse:** each room lives 1–24 hours, and anyone can add an hour (up to 24 hours in all). Warnings come at 1 hour, 10 minutes and 1 minute left.
- **Scheduled rooms:** pick a start time up to a week ahead; the link shows a countdown until it opens.
- **Sharing:** invite by link or QR code, with an optional passcode that isn't part of the link.
- **Chat:** replies, reactions, @mentions, polls, photos, link previews, multi-line messages, and editing or deleting your own messages.
- **Disappearing messages:** an optional timer of 1 minute or 1 hour per message.
- **Catching up:** a "new since your last visit" divider, plus a ping and a desktop notification when someone mentions you.
- **Hosts** (whoever created the room) can mute or remove people, delete any message, and end the room early.
- **Save a copy:** download the chat as a text file before it burns out. The file is made in your browser.
- **Accessible:** keyboard-friendly dialogs, and screen readers hear new messages without every reaction being read out.

## Running it

Requires Node.js 20 or newer.

```bash
npm install
npm start      # http://localhost:3000
npm run dev    # restarts on file changes
npm test       # 52 tests, also run on every push by GitHub Actions
```

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `IMAGE_BUDGET_MB` | `200` | Memory for photos across all rooms |
| `SNAPSHOT_FILE` | `.data/rooms.json` | Where rooms are parked during a restart |
| `TRUST_PROXY` | off | Hop count behind a load balancer, so invite links use the public `https` address |
| `CLIENT_IP_HEADER` | off | A header your CDN sets to each visitor's address (e.g. `cf-connecting-ip`), used for rate limits. Only set it if the CDN overwrites that header |

## Deploying

The app needs a server that keeps WebSocket connections open, and must run as **one instance**, because rooms live in that process's memory.

**Render** (where the live site runs): [render.yaml](render.yaml) is a Blueprint for one free web service. In the Render dashboard choose **New → Blueprint** and pick this repository; it sets `TRUST_PROXY=3` and `CLIENT_IP_HEADER=cf-connecting-ip` for Render's proxies. The free plan sleeps after 15 quiet minutes, which would clear every room, so a [GitHub Actions job](.github/workflows/keep-awake.yml) visits the site every 5 minutes to keep it awake (and emails the owner if it's down). There's no disk on the free plan, so redeploys still clear rooms.

**Elsewhere:** a [Dockerfile](Dockerfile) is included (mount a volume at `/data` to keep rooms across restarts), and [fly.toml](fly.toml) works for Fly.io. Serve the app over HTTPS: browsers only allow notifications and the copy button on secure pages.

## Privacy and security

- **Nothing is kept.** Rooms, messages and photos live only in memory and are deleted when the room burns out. During a normal restart, rooms are written to `SNAPSHOT_FILE` and the file is deleted as soon as they're loaded again; a crash simply loses them.
- **No third-party requests.** Fonts are served by the app. The only exception is link-preview images, which load from the linked site.
- **Content-Security-Policy:** pages may only run the site's own scripts and styles, so injected markup wouldn't run. Room links aren't passed on to other sites (`Referrer-Policy: no-referrer`).
- **Passcodes** are stored only as a hash. Photos load from private links that only people in the room are given.
- **Link previews** can't be used to reach internal services: the server refuses private and local addresses, checks every redirect, and caps each fetch at 4 seconds and 512 KB.
- **Abuse limits:**
  - 10 actions per 10 seconds per person.
  - 10 new rooms an hour per visitor.
  - 5 wrong passcodes per room every 15 minutes, which reconnecting doesn't reset.
  - At most 500 open and 100 scheduled rooms, counted separately.

## How it's built

Node.js, Express and Socket.IO on the server; plain HTML, CSS and ES modules in the browser, with no framework and no build step.

```
src/
  server.js    HTTP routes and Socket.IO events
  chat.js      Room state: members, messages, polls, photos, moderation, snapshots
  preview.js   Link previews
  limits.js    Rate limiting
  demo.js      The pre-filled demo room
  index.js     Startup, restart snapshot, shutdown
public/
  index.html, home.js   Home page
  room.html, room.js    Chat room
  room/, lib/           Modules for the room page, and ones both pages share
  clock.js              Corrects countdowns for devices whose clock is off
  fonts/                Self-hosted fonts (SIL Open Font License)
test/                   Unit and end-to-end tests (node:test)
```
