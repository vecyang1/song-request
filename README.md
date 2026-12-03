# Song Request

Lightweight, mobile-first live busking song-request web app (`/` for public audience, `/host` and `/admin` for singer operator console) with real-time Server-Sent Events (SSE), tri-lingual UI (`zh` / `en` / `ja`), session-cookie authentication, singer key/capo teleprompter notes, and stage settings.

Built on top of upstream [`Lixiaolongli/song-request`](https://github.com/Lixiaolongli/song-request) with clean attribution.

## Features

- **Single-process Node >=18 server** (`server.js`) with a single runtime dependency (`qrcode`) and zero database overhead.
- **Public Audience Page (`/`)**: 100% public, instant scan-and-order UX, real-time queue status, search & genre filter chips, and optional Tip QR card. Never exposes hidden songs or host-only key/capo notes.
- **Session-Authenticated Operator Panel (`/host`, `/admin`)**:
  - Clean login gate with password-manager autofill (`username="host"`, `autocomplete="current-password"`), `POST /api/auth/login` issuing a 30-day HMAC-signed `HttpOnly; SameSite=Lax` cookie (`Secure` on HTTPS), `POST /api/auth/logout`, `GET /api/auth/me`, plus `?host=<HOST_KEY>` magic-link login that auto-strips the key from the URL bar.
  - **Queue & Singer Teleprompter**: Now Playing + Up Next queue cards display host-only `keyNote` (e.g. `G · Capo 2`) for quick capo/key checks while performing.
  - **Song Manager**: Search, visibility filter (`All / Visible / Hidden`), Add/Edit modal, 1-tap show/hide toggle synced live via SSE, multi-line Batch Import (`Title - Artist | Genre | Key Note`), and JSON backup export.
  - **Stage Settings & Tip QR**: Custom stage name, custom tip prompt, max active requests per listener, accepting switch, and Tip QR upload/preview/remove (`<= 2MB` PNG/JPEG/WebP).
  - **Observability & Self-Test**: Live SSE client counter, active/total song count, interactive `/health` latency probe, and 1-click simulated test request (`POST /api/test-request`).
- **Tri-lingual UI (`zh` default, `en`, `ja`)**: Compact segmented switcher persisted in `localStorage` and `?lang=`, strict single-language rendering per locale.
- **Production Hardening**: Zero-disk `GET /health`, `HOST_KEY` env override, timing-safe auth, atomic JSON/image writes, graceful `SIGINT`/`SIGTERM` shutdown, and non-root Alpine Docker image.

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
| `DATA_DIR` | `./data` | Persistent storage for `songs.json`, `queue.json`, `settings.json`, and `tip.png` |
| `PUBLIC_URL` | auto | Canonical public base URL encoded into QR codes (e.g. `https://song.example.com`) |
| `HOST_KEY` | generated | Stable operator password/key (overrides saved key in `queue.json`) |
| `MAX_PENDING` | `2` | Default max simultaneous active requests per audience client |
| `MAX_WAITING` | `60` | Max waiting items in queue |

## Docker Deployment

```bash
docker compose up -d --build
```

Mount a persistent host directory (for example `/var/lib/song-request:/data`, owned by UID `1000:1000`) so `songs.json`, `queue.json`, `settings.json`, and `tip.png` survive container rebuilds. On first boot with an empty volume, `songs.json` auto-seeds from `data/songs.sample.json`.

## Testing

```bash
npm test
```

Runs `test/integration.mjs` against an isolated temporary `DATA_DIR` covering `/health`, session cookie login/logout, fail-closed `401`/`403` auth, host-only `keyNote` isolation, hidden song filtering, song CRUD & batch import, stage settings persistence, Tip QR upload/delete, SSE live sync, and `HOST_KEY` env override.

## Attribution

Core architecture inspired by and adapted from [`Lixiaolongli/song-request`](https://github.com/Lixiaolongli/song-request).
