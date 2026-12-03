---
name: Song Request — Dali Daylight & Stage Companion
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
  max-width: 760px
  section-pad-y-desktop: 1.5rem
  section-pad-y-mobile: 1rem
  component-gap: 0.75rem
---

## Brand & Style

Song Request & Stage Companion (`v2.0.0`) pairs two high-contrast, minimalist acoustic surfaces engineered for outdoor street busking across afternoon sunlight and evening sets:

- **Dali Warm Daylight (`:root`, default)**: Warm sunlit limestone ground (`--bg`) with crisp white surfaces (`--surface-1`) and deep terracotta-amber accents (`--accent`, `>= 5:1` contrast) so phone and tablet screens never turn into unreadable mirrors under direct outdoor sunlight.
- **Dark Stage (`:root[data-theme="dark"]`)**: Deep obsidian ground with elevated charcoal cards and warm acoustic amber accents for dusk and night sets without glare.

Executable CSS token authority lives exclusively in `public/tokens.css`, consumed by `public/style.css` and resolved early before first paint by `public/theme.js` (`localStorage['sr_theme_v2']` -> stage `settings.defaultTheme` -> `light`).

## Colors

All color tokens are defined once in `public/tokens.css` (`:root` and `:root[data-theme="dark"]`) and referenced via CSS custom properties in `public/style.css`:

- **Surfaces & Hairlines**: Unified container cards (`--surface-1`) with subtle inner dividers (`--hairline`) eliminate per-row boxed clutter across long setlists. `--stage-paper` and `--stage-bar-bg` frame the full-screen Performer Stage Companion; `--surface-qr` guarantees clean QR scanning on both themes.
- **Text & Contrast**: Primary ink (`--text-primary`) exceeds `16:1` contrast on both surfaces; secondary (`--text-secondary`) and muted (`--text-muted`) exceed WCAG AA (`>= 5.8:1`). Solid action buttons (`--accent`, `--ok`, `--live-solid`, `--danger`) pair with `--text-on-accent`, `--text-on-ok`, `--text-on-live`, and `--text-on-danger` (`>= 4.7:1` across both themes).
- **Stage Companion Chords & Sheets**: `--chord-ink` and `--chord-bg` highlight inline ChordPro chords (`>= 6.8:1` on `--stage-paper`); `--sheet-filter-dim` provides an optional night-dimming filter for white PDF/image guitar tabs on dark stages.

## Typography

- **2-Family System Stack**: `--font-sans` (CJK + Latin + Kana with zero webfont latency on outdoor 4G networks) paired with `--font-mono` for inline ChordPro chord tags, chord progressions, BPM, and sheet page indicators.
- **3-Size Body Scale**: `--text-sm` (`13px` legibility floor), `--text-base` (`15px` titles, inputs, buttons), `--text-lg` (`18px` headings, stage titles, and metrics), plus compact display `h1` (`--text-display`, `22px`).
- **Stage Companion Lyric Scaling**: `A-` / `A+` zoom drives the unitless `--stage-scale` multiplier (`1.0`, `1.15`, `1.35`, `1.6`) via `calc(var(--text-base) * var(--stage-scale))` and `--leading-lyric` (`1.85`) without adding extra body font-size tokens.
- **Numeric Rhythm & Strict Single-Language i18n**: Queue ranks, song counts, quota ratios (`M/3`), latency, and uptime use `.tabular` (`font-variant-numeric: tabular-nums`). `public/i18n.js` renders strict single-language copy for `zh` (default), `en`, and `ja` with zero bilingual parentheticals.

## Layout & Spacing

- **Audience `/` Transparency Without Bloat**: Compact clickable Now-Playing bar (`#now`, showing the guest's next `#position`) plus a 3-tab segmented nav (`点歌单` · `当前排队` · `我的点歌 M/3`) keeps `>= 5` (targeting `7–9`) hairline songs visible above the fold on `390x844` mobile while exposing the live Round-Robin ordered queue, 1-tap `撤回` self-cancel, and zero-result/persistent Wishlist capture.
- **Host `/host` Queue-First Console**: Opens directly into the `排队` tab beneath a 48px collapsible Live Observability Strip (`#obsToggle`) and single-row 5-tab bar (`排队` · `曲库` · `想听` · `二维码` · `设置`).
- **Performer Stage Companion (`#stageOverlay`)**: Full-screen slide-over workspace (`z-index: var(--z-stage)`) openable from Now Playing, any queued song, or any catalog song for live singing and practice review, using an explicit z-index hierarchy (`--z-sticky` -> `--z-bar` -> `--z-stage` -> `--z-sheet` -> `--z-toast`).
- **Touch Floor**: Every interactive control enforces `--touch-min: 44px` minimum hit target with zero horizontal overflow.

## Components

### Buttons
- **Audience Primary CTA**: Reserved for the single confirmation button inside the Request and Wishlist bottom sheets (`.btn-primary`). Song rows use a subtle `30px` circular ghost `+` inside a `44x44px` hit box.
- **Unmistakable Host Stage Controls**: Queue actions never reuse ambiguous `删除` labels. Now Playing provides `看谱提词` (`.btn-primary`), `唱完·下一首` (`.btn-ok-solid`), `取消此歌` (`.btn-danger`), and `退回队列` (`.btn-ghost`); waiting queue rows provide `开唱` (`.live-solid`), `看谱` (`.accent`), `置顶`, and `取消` (`.danger`). Permanent catalog deletion lives solely inside the song editor danger zone.

### Cards, Sheets & Stage Reader
- **Hairline Lists**: `.song-list` groups hairline-divided audience songs, public queue rows, wishlist votes, and host catalog rows (with native `role="switch"` visibility toggles).
- **Bottom Sheets**: `.sheet` slides up on mobile (`border-radius: var(--radius-sheet)`, `--shadow-sheet`) with a top grabber bar for request confirmation, post-request Tip QR, custom song wishlist submission, and song creation.
- **ChordPro & Multi-Page PDF/Image Reader**: Inline chords render via CSS `inline-flex` stacked chord-above-lyric chunks so CJK and Latin wrapping never drifts across zoom levels. Bottom thumb toolbar (`--stage-bar-bg`, `--shadow-bar`) hosts `A-`/`A+`, live semitone transpose (`-1/0/+1`), touch-pause auto-scroll, and Screen Wake Lock indicator. Multi-page PDFs render on `/host` only via lazy-loaded vendored PDF.js `<canvas>` pages (zero mobile Safari/WeChat `<iframe>` breaks) alongside native zoomable image galleries.

### Inputs
- `.input` and `.textarea` enforce `44px` minimum height, highlight with `--accent` focus borders and `--focus-ring`, apply `inputmode="numeric"` to numeric limits and BPM fields, and preserve password-manager autofill on the host login gate.

## Do's and Don'ts

### Do
- Keep every color, shadow, z-index, and motion duration centralized in `public/tokens.css`.
- Use crisp inline SVG icons (`stroke="currentColor"`) and respect `prefers-reduced-motion`.
- Build dynamic DOM nodes safely via `document.createElement` / `textContent` (zero `innerHTML`).
- Enforce strict privacy boundaries: never expose `keyNote`, `bpm`, `chordProgression`, `lyrics`, `externalTabUrl`, `sheets`, raw `clientId`, or wishlist items on public `/` endpoints.

### Don't
- Never use emoji characters as UI icons or decorative hero images above song lists.
- Never use `transition: all`, raw color/time literals outside `public/tokens.css`, or text smaller than `13px` above the fold.
- Never use `<iframe src="...pdf">` for mobile sheet preview or load PDF.js on the public `/` audience page.
- Never render mixed bilingual labels in a single active locale.
