# Song Request & Stage Companion (v3.0 Multi-Tenant Platform)

Lightweight, mobile-first multi-tenant live song-request, performer stage companion, and audience analytics platform built for street performers, acoustic venues, and live bands across Mainland China and global markets.

Built on top of upstream [`Lixiaolongli/song-request`](https://github.com/Lixiaolongli/song-request) with clean attribution.

## Key Capabilities

- **Zero-CDN China & Global Mobile Speed**: 100% same-origin assets, system font stack, crisp inline SVGs, and self-hosted host-only PDF.js (`legacy/build` + 109 CJK cmaps) for outdoor 4G and WeChat WebView reliability.
- **Multi-Tenant Stage Rooms (`/r/:slug` & `/r/:slug/host`)**:
  - Configurable root behavior via `ROOT_MODE=default_tenant|landing` and `DEFAULT_TENANT_SLUG` so single-stage deployments keep `/` and `/host` (`/admin`) backward-compatible while opening `/start`, `/login`, `/register`, `/app`, and `/platform`.
  - Strict tenant isolation in Node 22 built-in `node:sqlite` (`DatabaseSync`, WAL mode) + per-tenant isolated asset directories (`/data/tenants/<id>/sheets` & `tip.img`) + tenant-partitioned SSE fan-out.
- **Audience Experience (`/`, `/r/:slug`)**:
  - Daylight-first dual themes (**Dali Warm Daylight** default + **Dark Stage** night mode), tri-lingual UI (`zh` / `en` / `ja`).
  - Live Now-Playing bar, transparent Fair Round-Robin queue (`#1, #2, #3...`), per-guest song cap with 1-tap self-cancel, custom song Wishlist voting, and dual tipping (China WeChat/Alipay QR image + overseas HTTPS tip links).
- **Performer Console & Stage Companion (`/host`, `/r/:slug/host`)**:
  - Dual auth: Better Auth email/password & email OTP accounts + optional per-room Stage Key (`HOST_KEY` / `?host=` magic link with 1Password autofill).
  - Full-screen ChordPro transposer (`public/chordpro.js`), touch-pause auto-scroll, Screen Wake Lock, lazy PDF.js CJK canvas viewer, and multi-format setlist import/export (Lines / RFC 4180 CSV w/ UTF-8 BOM / full-fidelity JSON w/ lyrics / Starter Templates).
- **Built-In First-Party Room Insights & Privacy-First Analytics**:
  - Per-tenant `Insights` tab inside the host console (QR scans vs direct, unique listeners, conversion rate with `<30` sample guardrail, 24h peak hours in stage timezone, Top 20 songs, Top 10 wishlist gaps with 1-tap Promote, device/locale breakdown, and formula-safe CSV/JSON export).
  - Strict surface gating: zero third-party analytics on `/host`, `/admin`, `/r/:slug/host`, `/login`, `/register`, `/app`, and `/platform`; cache-neutral regional consent policy (`/api/consent/policy`) and `/privacy` controls.
- **Rental Lifecycle & Dual-Rail Monetization**:
  - 5-state lifecycle (`trial → active → grace → expired [read-only, export always open] → suspended`) with permanent `platform_owners` bypass.
  - Day-1 Free Trial + Platform Super-Admin Redeem/Activation Code Factory (`/platform`, `SR-XXXX-XXXX-XXXX`) + optional Stripe Embedded Checkout (`mode: 'payment'` prepaid time passes supporting Card, Apple Pay, Alipay, and WeChat Pay).

## Quick Start

```bash
cp .env.example .env
npm install
npm start
```

Requires **Node.js `>= 22.13.0`** (uses built-in `node:sqlite` with zero native C++ build dependencies).

Open:
- Audience (default stage): `http://localhost:3000/` (or `/r/<slug>`)
- Performer Console: `http://localhost:3000/host` (or `/r/<slug>/host`)
- SaaS Landing & Pricing: `http://localhost:3000/start`
- Singer Auth & Workspace: `http://localhost:3000/login` · `/register` · `/app`
- Platform Super-Admin: `http://localhost:3000/platform`
- Health Check (0-DB): `http://localhost:3000/health`

## Environment Variables

See [`.env.example`](.env.example) for the complete annotated list of configuration options (`ROOT_MODE`, `DEFAULT_TENANT_SLUG`, `HOST_KEY`, `BETTER_AUTH_SECRET`, `SESSION_SECRET`, `PLATFORM_ADMIN_KEY`, `ADMIN_EMAILS`, `JMAP_*`, `STRIPE_*`, and optional `GTM_CONTAINER_ID` / `CLARITY_PROJECT_ID` / `GA4_*`).

## Docker Deployment

```bash
docker compose up -d --build
```

Mount a persistent host volume (`DATA_HOST_DIR:/data`, owned by UID `1000:1000`). Upgrading from v2.0.x flat JSON files (`songs.json`, `queue.json`, `settings.json`, `wishlist.json`, `tip.png`, `sheets/`) triggers an automatic, idempotent backup + zero-copy migration into `/data/song-request.db` and `/data/tenants/t_default/`.

## Testing

```bash
npm test
```

Runs all three automated suites:
1. `test/integration.mjs` — 80 v2.x backward-compatibility assertions (ChordPro, `/health`, session cookies, Fair Round-Robin, wishlist, private sheets, restart persistence, `HOST_KEY` rotation).
2. `test/analytics.mjs` — Regional consent policy, Safari WebKit ITP `Set-Cookie`, 4-class visitor filter, zero-PII scrubber, GA4 Measurement Protocol mutual exclusion, CSV formula guard, and private-route hygiene.
3. `test/multitenant.mjs` — Legacy flat-file migration, Better Auth + `platform_owners`, multi-tenant 3-state isolation (`401`/`403`/`200`), tenant-partitioned SSE, 5-state rental lifecycle, redeem codes, Stripe webhook HMAC & idempotency, overseas tip links, and `ROOT_MODE=landing`.

## Attribution & Third-Party Licenses

- Core song-request concept adapted from [`Lixiaolongli/song-request`](https://github.com/Lixiaolongli/song-request).
- Authentication powered by [`better-auth`](https://github.com/better-auth/better-auth) (MIT) and `@better-auth/i18n` (MIT).
- Vendored host-only PDF renderer: [`pdfjs-dist@5.4.149`](https://github.com/mozilla/pdf.js) (Apache-2.0, license bundled at `public/vendor/pdfjs/LICENSE`).
