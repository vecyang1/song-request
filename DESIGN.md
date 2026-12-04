---
name: Song Request — NetEase Vinyl × Dali Daylight & Stage Companion
colors:
  surface: '#ffffff'
  surface-container: '#efece5'
  on-surface: '#18181b'
  on-surface-variant: '#4a4a52'
  primary: '#b45309'
  on-primary: '#ffffff'
  primary-container: '#e5e0d6'
  secondary: '#be123c'
  tertiary: '#15803d'
  background: '#f7f4ee'
  outline: '#5e5e67'
typography:
  headline-h1:
    fontFamily: PingFang SC
    fontSize: 22px
    fontWeight: '700'
    lineHeight: '1.3'
    letterSpacing: -0.02em
  body-std:
    fontFamily: PingFang SC
    fontSize: 15px
    fontWeight: '400'
    lineHeight: '1.5'
rounded:
  sm: 0.5rem
  DEFAULT: 0.75rem
  md: 0.75rem
  lg: 1rem
  full: 9999px
spacing:
  max-width: 1040px
  section-pad-y-desktop: 2.5rem
  section-pad-y-mobile: 1.5rem
  component-gap: 0.75rem
---

## Brand & Style

Song Request & Stage Companion (`v3.1.0`) translates **NetEase Cloud Music's tactile album-cover & spinning-vinyl music language** into two warm, high-contrast acoustic surfaces engineered for street busking, courtyard sets, and livehouse stages across afternoon sunlight and night sets:

- **Dali Warm Daylight (`:root`, default)**: Sunlit limestone cream ground (`--bg: #f7f4ee`), crisp white raised sheets (`--surface-1: #ffffff`), warm parchment containers (`--surface-2: #efece5`), deep ink (`--text-primary: #18181b`), terracotta-amber accent (`--accent: #b45309`), live rose (`--live: #be123c`), and forest sage (`--ok: #15803d`). Preserved verbatim for outdoor sun readability and warm organic character—never NetEase's harsh `#C20C0C` crimson.
- **Dark Stage (`:root[data-theme="dark"]`)**: Deep obsidian ground (`--bg: #0b0b0f`), raised charcoal decks (`--surface-1: #14141b`), tungsten amber accent (`--accent: #f5a623`), and warm ivory ink (`--text-primary: #f8fafc`) for glare-free evening sets.

Executable CSS token authority lives exclusively in `public/tokens.css`, consumed by `public/style.css`, `public/landing.css`, `public/portal.css`, and `public/analytics.css`, and resolved before first paint by `public/theme.js`.

### Visual Inspiration & Benchmark Intake
- **Mobbin iOS Music Benchmarks** (`Apple Music`, `Spotify`, `SoundCloud`): borderless cover-art-first track lists with `46–48px` rounded-square thumbnails, atmospheric cover-tinted top wash fading smoothly into page ground, floating frosted-glass mini-player pinned above bottom safe area, and concise benefit-led plan cards without boxed marketing walls.
- **NetEase Cloud Music (`网易云音乐`) Signatures**: Playlist Detail (`歌单详情页`) square cover sleeve with peeking matte-black vinyl disc, clean indexed tracklist with single quiet `+` / animated equalizer trailing affordance, floating spinning black-vinyl mini-bar (`--dur-vinyl: 18s`), and visual "我的歌单" square-cover room cards.

## Colors

All color, gradient, scrim, blur, shadow, and motion tokens are defined once in `public/tokens.css` (`:root` and `:root[data-theme="dark"]`) and consumed exclusively via `var(...)` across all stylesheets:

- **Core Surfaces & Hairlines**: Preserved verbatim from v2.0.0 (`--bg`, `--surface-1`, `--surface-2`, `--surface-hover`, `--hairline`). Song rows drop outer card cages on mobile and sit cleanly on page ground with hairline bottom dividers and subtle `--row-hover` feedback.
- **Atmospheric Cover Wash & Photo Scrims**: `--hero-wash-gradient` tints the audience playlist header using a blurred `/assets/stage-cover.webp` backdrop (`--hero-blur: 30px`) while maintaining `>= 10:1` primary ink legibility in both themes. `--photo-hero-scrim` and `--auth-photo-scrim` protect `--photo-ink` (`#faf8f4`, `>= 10:1`) over full-bleed 35mm golden-hour stage photography without muddying the sunlit center frame.
- **Vinyl Record & Frosted Mini-Bar**: `--vinyl-disc-bg` renders matte black grooved vinyl with warm specular highlight (`--shadow-vinyl`); `--minibar-bg` + `--minibar-border` + `--glass-blur` (`18px`) create the floating glass mini-player bar.
- **WCAG Contrast Floor**: Primary ink exceeds `16:1`; secondary and muted ink exceed `5.8:1`; solid CTA pairs (`--accent`/`--text-on-accent`, `--ok`/`--text-on-ok`, `--live-solid`/`--text-on-live`, `--danger`/`--text-on-danger`) exceed `4.7:1` in both themes.

## Typography

- **2-Family System Stack**: `--font-sans` (CJK + Latin + Kana, zero external font downloads for instant 4G / WeChat load) paired with `--font-mono` strictly for ChordPro chords, BPM, room slugs, and redeem codes.
- **Strict 3-Size Body Scale + Exempt Display/Hero**:
  - Body scale (3 concrete steps only): `--text-sm` (`13px` legibility floor — zero text `< 13px` above the fold), `--text-base` (`15px` song titles, body copy, inputs, buttons), `--text-lg` (`18px` section headers, room titles, metrics).
  - Exempt display/hero tokens: `--text-display` (`22px` stage/page `h1`), `--text-hero` (`clamp(2rem, 5vw, 3.25rem)` with `--leading-hero: 1.12` and `-0.03em` tracking for `/start` full-bleed hero `h1`).
- **Numeric Rhythm & Minimalist Copy**: All ranks, track numbers, song counts, prices, and quotas use `.tabular` (`font-variant-numeric: tabular-nums`). Copy across `zh` (default), `en`, and `ja` is strictly single-language, minimalist (2–6 word labels, single-sentence benefits), zero emojis, and zero duplicate claims.
- **Stage Companion Lyric Scaling**: `A-` / `A+` drives unitless `--stage-scale` (`1.0`, `1.15`, `1.35`, `1.6`) via `calc(var(--text-base) * var(--stage-scale))` and `--leading-lyric` (`1.85`).

## Visual Asset Pack (`public/assets/`)

All imagery is self-hosted WebP inside `public/assets/` (zero third-party image CDNs, total pack `< 500 KB`, `loading="lazy"` on below-the-fold rows, `fetchpriority="high"` on above-the-fold hero covers):

| Asset | Aspect / Size | Slots & Purpose |
|---|---|---|
| `/assets/hero-stage.webp` | `16:9` (`1280×720`) | `/start` full-bleed `y=0` hero photography; `/login` & `/register` desktop split visual panel (`object-position: 62% center`). |
| `/assets/stage-cover.webp` | `1:1` (`640×640`) | `/` & `/r/:slug` Playlist Detail cover (`104px`/`124px`) + blurred atmospheric backdrop + floating spinning Vinyl Mini-Bar center label; `/host` Vinyl Now-Playing Deck center label. |
| `/assets/feature-crowd.webp` | `4:3` (`800×600`) | `/start` Editorial Story Block 1 (Audience scan & fair queue). |
| `/assets/feature-stage.webp` | `4:3` (`800×600`) | `/start` Editorial Story Block 2 (Private chords, transpose & PDF sheets). |
| `/assets/feature-insights.webp` | `4:3` (`800×600`) | `/start` Editorial Story Block 3 (Dual tipping & gig insights). |
| `/assets/cover-folk.webp` | `1:1` (`360×360`) | Song thumbnail & room cover for Folk / `民谣` / `フォーク` (also fallback default). |
| `/assets/cover-pop.webp` | `1:1` (`360×360`) | Song thumbnail & room cover for Pop / `流行` / `ポップ`. |
| `/assets/cover-rock.webp` | `1:1` (`360×360`) | Song thumbnail & room cover for Rock / `摇滚` / `ロック`. |
| `/assets/cover-indie.webp` | `1:1` (`360×360`) | Song thumbnail & room cover for Indie / R&B / `独立` / `怀旧` / `粤语`. |
| `/assets/cover-jp.webp` | `1:1` (`360×360`) | Song thumbnail & room cover for Japanese / `日语` / `日文` / `City Pop`. |
| `/assets/cover-en.webp` | `1:1` (`360×360`) | Song thumbnail & room cover for English / `英文` / `欧美` / `洋楽` / `Acoustic`. |

## Layout & Spacing

- **Audience Stage (`/` & `/r/:slug`) — NetEase Playlist Detail + Floating Spinning Vinyl Mini-Bar**:
  - Opens directly into live music content (zero marketing banner): atmospheric blurred cover header with `104px` (mobile) / `124px` (desktop) rounded square stage cover + peeking matte-black vinyl disc, concise stage title, 1-line live status (`开放中 · 108 首` / `排队 7 首`), and compact circular icon quick-actions (Search jump / Wishlist / Tip).
  - Borderless 3-tab underline/subtle switcher (`点歌单` · `排队` · `我的 M/3`, preserving `#audTabs` & `#audCatalogBadge`) + NetEase capsule search bar + borderless horizontal genre scroll tabs (`全部 · 民谣 · 摇滚 · 流行 · 英文` with accent active underline/tint, eliminating thick bordered pill button walls).
  - Borderless hairline indexed song list (`46×46px` mood artwork on left, crisp 2-line title + artist/tag in middle, minimalist quiet `+` circle or live equalizer + `#N` queue rank on right).
  - Floating frosted-glass Spinning Vinyl Mini-Bar (`--z-minibar: 25`, height `--minibar-height: 60px`) pinned cleanly above bottom safe area (`bottom: calc(12px + env(safe-area-inset-bottom, 0px))`), spinning slowly (`--dur-vinyl: 18s`) when a song is playing or queued and opening the `排队` tab on tap. Body reserves `--minibar-clearance: 96px` so the bottom item never collides.
- **Landing & Pricing (`/start`, `/pricing`) — Music Editorial Page**:
  - Full-bleed photographic hero (`hero-stage.webp`) bleeding directly to `y = 0` behind a translucent borderless topbar (adds `--nav-glass-bg` on scroll). Headline `<= 16` words, 1-sentence subtitle, single primary CTA (`免费开启 14 天` -> `/register`) plus subtle text link (`看现场示例` -> `/`). Zero `01/02/03` step boxes, zero KPI strips, zero duplicate feature grids.
  - 3 asymmetric alternating editorial photo-story rows (`4:3` real photography + concise 1-line benefit headline + 1-sentence caption).
  - NetEase-VIP-style Prepaid Pass section: segmented `¥ / $` currency switch + 3 paid pass cards (`30天 / 90天 / 365天`, highlighting `90天`) + subtle inline 14-day free trial footer note + clean borderless SVG-assisted payment method strip (Card · Apple Pay · Alipay · WeChat Pay · Redeem Code).
- **Auth (`/login`, `/register`)**: Desktop 2-column split (`44%` full-height `hero-stage.webp` editorial atmosphere + `56%` clean form column, eliminating nested double-tab clutter by moving Password/OTP switch to a quiet inline link toggle). Mobile displays a compact circular vinyl emblem above the clean borderless-feeling form.
- **Singer Workspace (`/app`)**: NetEase "我的歌单" visual Room Cover Cards (each card leads with a `76×76` rounded cover sleeve + subtle status dot + song count + compact quota strip + primary Host button and secondary icon/link actions). Billing tab presents a sleek VIP Pass grid with real Stripe Embedded Checkout mount and inline Redeem Code strip.
- **Host Console (`/host`, `/r/:slug/host`)**: Preserves 100% of Queue, Catalog, Wishlist, Insights, QR, Settings, Stage Companion (`#stageOverlay`), ChordPro transposer, PDF.js sheet viewer, and 1Password login autofill. Upgrades Now Playing into a **Vinyl Stage Deck** (spinning matte-black vinyl disc cradling `stage-cover.webp` while live, clear `看谱提词` + `唱完·下一首` primary controls) and adds `40×40` mood artwork thumbnails to waiting queue and catalog rows.
- **Touch Floor**: Every interactive control enforces `--touch-min: 44px` minimum hit target with zero horizontal overflow across `390×844` mobile and `1440×900` desktop.

## Components

### Buttons & Selection Controls
- **Single Primary CTA per Section**: Reserve `.btn-primary` for one primary action per section/sheet (hero CTA, sheet confirm, create room, Host Stage View).
- **Borderless Selection Controls**: Use underline tabs (`.genre-tab`), connected segmented toggles (`.seg-filter`, `.lang-switch`), and native `role="switch"` toggles rather than bordered oval button walls.
- **Unmistakable Host Controls**: Retain explicit non-ambiguous host verbs (`看谱提词`, `唱完·下一首`, `取消此歌`, `退回队列`, `开唱`, `看谱`, `置顶`, `取消`).

### Vinyl & Track Components
- **`.vinyl-sleeve`**: `104px`/`124px` square cover (`--radius-cover`, `--shadow-cover`) with a CSS-rendered peeking black vinyl record (`--vinyl-disc-bg`) protruding `18px` to the right.
- **`.vinyl-mini-bar`**: Floating frosted-glass pill (`--minibar-bg`, `backdrop-filter: blur(var(--glass-blur))`, `--shadow-minibar`) with a `42px` rotating vinyl disc (`.vinyl-disc.is-spinning`), current/next song info, and queue jump trigger. Pauses rotation when idle or under `prefers-reduced-motion: reduce`.
- **`.track-row`**: Borderless hairline row with `46×46` `.track-art` (`--radius-art`, `object-fit: cover`), 2-line `.track-info`, and quiet trailing `.track-action` (`+` icon, or live 3-bar equalizer + `#N` rank text—never heavy bordered pills).

### Inputs, Sheets & Stage Reader
- `.input` and `.textarea` enforce `44px` minimum height, `--accent` focus border, and `--focus-ring`.
- Bottom sheets (`.sheet`) slide up cleanly (`--dur-slow`, `--ease-out`) with grabber handle and `--shadow-sheet`.
- Stage Companion (`#stageOverlay`) preserves inline ChordPro stacked chords, zoomable PDF.js `<canvas>` pages, touch-pause auto-scroll, and Wake Lock.

## Do's and Don'ts

### Do
- Keep every color, gradient, scrim, blur, shadow, z-index, and motion duration centralized in `public/tokens.css`.
- Use crisp inline SVG icons (`stroke="currentColor"`), real self-hosted `/assets/*.webp` photography, explicit CSS transition properties (`--dur-fast` / `--dur-base` + `--ease-out`), and `@media (prefers-reduced-motion: reduce)`.
- Build all dynamic DOM via `document.createElement` / `textContent` (zero `innerHTML`) and keep every tab/currency switcher URL-synced with `popstate`.
- Use semantic class names (`.status-mark`, `.queue-flag`, `.genre-tab`, `.track-rank`) instead of pill/chip/badge naming to keep visual surfaces quiet and pass `unslop audit --strict`.
- Preserve privacy boundaries: never expose `keyNote`, `bpm`, `chordProgression`, `lyrics`, `externalTabUrl`, `sheets`, raw `clientId`, or wishlist items on public `/` endpoints, and never load analytics on private routes.

### Don't
- Never switch away from the Dali Warm Daylight / Dark Stage palette or inject NetEase crimson `#C20C0C`.
- Never use emoji characters, stack names in user-facing copy, decorative `01`/`02` numbered step boxes, nested card-in-card cages, eyebrows above hero headings, `transition: all`, `<br><em>` headline splits, or raw CSS color/duration literals outside `public/tokens.css`.
- Never place text smaller than `13px` (`--text-sm`) above the fold or load external image/font CDNs.
- Never render mixed bilingual text within a single active locale.
