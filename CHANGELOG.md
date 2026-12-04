# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - 2026-12-04

### Features
- **Multi-Tenant Stage Rental Architecture**: Modularized ESM backend (`src/`) backed by Node 22 built-in `node:sqlite` (`DatabaseSync`, WAL mode), per-tenant isolated asset directories (`/data/tenants/<id>/{sheets,tip.img}`), tenant-partitioned SSE fan-out, and automatic idempotent migration from v2.0.x flat JSON/sheets storage.
- **Backward-Compatible Routing**: Configurable `ROOT_MODE=default_tenant|landing` + `DEFAULT_TENANT_SLUG` keeps `/`, `/host`, `/admin`, and legacy `/api/*` intact alongside `/r/:slug`, `/r/:slug/host`, `/api/r/:slug/*`, `/start`, `/pricing`, `/login`, `/register`, `/app`, `/platform`, and `/privacy`.
- **China & Global Authentication**: Integrated Better Auth v1.7 (`emailAndPassword` + `emailOTP` + `@better-auth/i18n` + `wi-web-kit/pages-auth`) with non-blocking Mailbux JMAP delivery, per-room rotatable Stage Keys, and permanent `platform_owners` bypass.
- **Dual-Rail Rental Billing & Super-Admin Console**: Added 5-state rental lifecycle (`trial`, `active`, `grace`, `expired` read-only with export always open, `suspended`), atomic Redeem/Activation Code factory (`SR-XXXX-XXXX-XXXX`), Stripe Embedded Checkout prepaid passes (`mode: 'payment'`, Card/Alipay/WeChat Pay) with HMAC-verified idempotent webhooks, and isolated `/platform` super-admin console.
- **Built-In First-Party Insights & Privacy Controls**: Added Host Console `Insights` tab (QR scans vs direct, unique listeners, conversion rate with `<30` sample guardrail, local-timezone 24h peak activity, Top 20 songs, Top 10 wishlist gaps w/ 1-tap promote, device/locale breakdown, formula-safe UTF-8 BOM CSV & JSON export), cache-neutral `/api/consent/policy`, Safari WebKit ITP `Set-Cookie` attribution, `/privacy` preference page, and non-blocking CN GA4 MP failover with strict zero-PII and private-route exclusion.
- **Songbook Portability & Global Tipping**: Added multi-format import (lines / RFC 4180 CSV / JSON), server-backed full-fidelity JSON & UTF-8 BOM CSV export (preserving `lyrics`), sanitized starter songbook templates (`cn-folk-pop`, `en-acoustic`, `jp-acoustic`), stage timezone selector, and overseas HTTPS tip links alongside China Tip QR.

## [2.0.4] - 2026-12-04

### Features
- Add floating back-to-top button and live total song counters (`0d6f59f`)
- Light-first dual themes, fair round-robin queue, wishlist, ChordPro transposer, and stage sheet companion (`7411a9a`)
- Dual-surface themes, hairline lists, collapsible observability strip, and bottom-sheet flows (`b4b9924`)
- Add web session auth, song CRUD/keyNote teleprompter, tri-lingual UI, Docker/Traefik deploy, and tests (`6988df7`)

### Fixes
- Clear mobile Stage Companion thumb bar behind back-to-top button (`a217edc`)
- Match queued songs by songId with title fallback for inline catalog badges (`ca070ab`)
- Bust WeChat/Safari asset cache via ?v= and surface live queue badges above the fold (`5bbce2b`)
- Stack stage header title/badge cleanly, dedupe BPM suffix, and remove anchor button underlines (`c711bed`)

### Improvements
- 界面重做：舞台夜风格，渐变标题、跳动均衡器、分类彩色标签与玻璃拟态卡片 (`fe3ed10`)
- 观众端加打赏卡片：服务器放 data/tip.png 即开启，不放自动隐藏 (`6669af4`)
- Provision: 把 pm2 软链进 /usr/local/bin，非 root 部署才能找到它 (`58d8ed8`)
- 补齐云服务器部署工具链与 GitHub 推送说明 (`bab4988`)
- 扫码点歌 H5：观众端 + 主持人控制台 (`6398f01`)
