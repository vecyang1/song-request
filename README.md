# Song Request & Stage Companion

Lightweight, mobile-first live busking song-request & performer stage companion web app (`/` for public audience, `/host` and `/admin` for singer operator console) with real-time Server-Sent Events (SSE), daylight-first dual themes (`light` default + `dark` night stage), tri-lingual UI (`zh` / `en` / `ja`), fair Round-Robin queue interleaving, zero-dependency ChordPro transposer, and host-only private guitar sheet preview.

Built on top of upstream [`Lixiaolongli/song-request`](https://github.com/Lixiaolongli/song-request) with clean attribution.

## Features

- **Daylight-First Dual Surfaces**: Defaults to **Dali Warm Daylight** (`data-theme="light"`) for outdoor afternoon sun readability, with a 1-tap toggle to **Dark Stage** (`data-theme="dark"`) for dusk/evening sets.
- **Public Audience Experience (`/`)**:
  - 100% public, compact live Now-Playing strip, and 3-tab navigation (`Songs` / `Queue` / `Mine`).
  - Full ordered public queue transparency (`#1, #2, #3...`) with **Fair Round-Robin** turn interleaving, per-guest 3-song cap (`M/3`), and 1-tap self-cancel (`DELETE /api/request/:id`) using opaque HMAC `ownerTag` isolation (raw `clientId` and host stage notes never leak).
  - Custom song **Wishlist** submission (`POST /api/wishlist`) with demand vote aggregation.
- **Session-Authenticated Operator Console (`/host`, `/admin`)**:
  - Clean login gate with password-manager autofill (`username="host"`, `autocomplete="current-password"`), 30-day HMAC-signed `HttpOnly; SameSite=Lax` cookie (`Secure` on HTTPS), plus `?host=<HOST_KEY>` magic-link auto-strip.
  - **Unambiguous Stage Queue Controls**: `Stage View`, atomic `Done & Next` (`POST /api/queue/finish-next`), `Cancel Song`, `Back to Queue`, `Play`, `Pin`, and `Cancel` (never ambiguous with catalog delete).
  - **Performer Stage Companion**: Full-screen slide-over openable from Now Playing, Queue, or Catalog with pinned live SSE controls, zero-dependency **ChordPro parser & transposer** (`public/chordpro.js`, inline-flex CJK chord-above-lyric layout, `A-/A+` zoom, touch-pause auto-scroll, Screen Wake Lock), **host-only lazy vendored PDF.js** (`pdfjs-dist@5.4.149` legacy canvas + CJK cmaps + multi-image sheet stack + night-dimming toggle), and inline edit/sheet upload (`<= 15MB` PDF/PNG/JPEG/WebP stored privately in `DATA_DIR/sheets/`).
  - **Catalog, Wishlist & Stage Settings**: Hairline song list with iOS visibility switches, multi-line Batch Import, JSON export, Wishlist demand votes with 1-tap Promote, live `/health` probe, 1-click simulated test request, and Tip QR upload/remove (`<= 2MB`).

## Quick Start

```bash
npm install
npm start
```

Open:
- Audience: `http://localhost:3000/`
- Operator Console: `http://localhost:3000/host` (or `/admin`)
- Health: `http://localhost:3000/health`

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP listen port |
| `BIND` | `0.0.0.0` | Bind address |
| `DATA_DIR` | `./data` | Persistent storage for `songs.json`, `queue.json`, `settings.json`, `wishlist.json`, `tip.png`, and `sheets/` |
| `PUBLIC_URL` | auto | Canonical public base URL encoded into QR codes (e.g. `https://song.example.com`) |
| `HOST_KEY` | generated | Stable operator password/key (overrides saved key in `queue.json`) |
| `MAX_PER_USER` | `3` | Default max simultaneous active requests per audience client |
| `MAX_WAITING` | `80` | Max waiting items in queue |

## Docker Deployment

```bash
docker compose up -d --build
```

Mount a persistent host directory (for example `/var/lib/song-request:/data`, owned by UID `1000:1000`) so all state and private guitar sheets survive container rebuilds.

## Testing

```bash
npm test
```

Runs `test/integration.mjs` covering ChordPro parsing/transposition, `/health`, vendored PDF.js assets, session cookie auth, fail-closed `401`/`403`, 3-song cap & Fair Round-Robin interleaving, self-cancel, atomic `finish-next`, Wishlist votes/promote, Private Sheet upload/range streaming/path-traversal protection, strict privacy isolation, and restart persistence.

## Attribution & Third-Party Licenses

- Core architecture inspired by and adapted from [`Lixiaolongli/song-request`](https://github.com/Lixiaolongli/song-request).
- Vendored host-only PDF renderer: [`pdfjs-dist@5.4.149`](https://github.com/mozilla/pdf.js) (Apache-2.0, license bundled at `public/vendor/pdfjs/LICENSE`).
