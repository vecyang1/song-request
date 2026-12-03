---
name: Song Request — Acoustic Dusk
colors:
  surface: '#14141b'
  surface-container: '#1c1c26'
  on-surface: '#f8fafc'
  on-surface-variant: '#b8bcc8'
  primary: '#f5a623'
  on-primary: '#0b0b0f'
  primary-container: '#242432'
  secondary: '#f43f5e'
  tertiary: '#22c55e'
  background: '#0b0b0f'
  outline: '#9398a8'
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

Acoustic Dusk is a minimalist, high-contrast dark stage interface built for outdoor live busking. Both routes (`/` public audience request flow and `/host` / `/admin` singer operator console) prioritize immediate legibility in dusk and evening light, instant scan-and-order ergonomics inside mobile browsers (`390px`), and zero decorative clutter.

Executable CSS token authority lives exclusively in `public/tokens.css`, consumed by `public/style.css`.

## Colors

All color tokens are defined once in `public/tokens.css` (`:root`) and referenced via CSS custom properties in `public/style.css`:

- **Surfaces (Dark Stage)**: Deep obsidian ground (`--bg`) with elevated charcoal cards (`--surface-1`, `--surface-2`) and subtle hairline borders (`--border-subtle`, `--border-strong`). White QR framing (`--surface-qr`) ensures reliable camera scanning.
- **Text & Contrast**: Primary headings and body ink (`--text-primary`) achieve >15:1 contrast on cards; secondary (`--text-secondary`) and muted (`--text-muted`) exceed WCAG AA (`>= 4.5:1`). Accent CTA labels use dark ink (`--text-on-accent`) on warm amber (`--accent`) for >10:1 contrast.
- **Semantic Accents**: Warm acoustic amber (`--accent`) marks primary actions, active selections, and host-only singer key/capo teleprompter pills (`.key-badge`); live rose (`--live`) signals Now Playing state; emerald (`--ok`) signals open requests and healthy SSE/HTTP probes; crimson (`--danger`, `--danger-hover`) signals destructive actions with `>= 6:1` hover contrast.

## Typography

- **Font Family**: Single system UI sans stack (`--font-sans`) covering Simplified Chinese, English, and Japanese with zero webfont download latency on outdoor mobile networks.
- **3-Size Body Scale**: `--text-sm` (`13px` legibility floor for metadata, key/capo badges, and pills), `--text-base` (`15px` for song titles, inputs, buttons), `--text-lg` (`18px` for now-playing title, modal headings, and stat counters), plus compact display `h1` (`--text-display`, `22px`).
- **Numeric Rhythm**: All queue positions, counts, latency readings, and uptime values apply `.tabular` (`font-variant-numeric: tabular-nums`).
- **Strict Single-Language i18n**: `public/i18n.js` renders strict single-language copy for `zh` (default), `en`, and `ja` with zero bilingual parentheticals.

## Layout & Spacing

- **Opening-Screen Directness**: `/` opens directly into Now Playing and the searchable setlist; `/host` opens directly into the Login Gate when unauthenticated or live observability + queue controls when authenticated.
- **Responsive Topbar**: `.topbar` wraps cleanly below `520px` so `.topbar-host .brand` occupies row 1 without ellipsis clipping and `.topbar-host .top-actions` spans row 2 evenly.
- **Touch Floor**: All interactive controls enforce `--touch-min: 44px` minimum height with zero horizontal overflow.

## Components

### Buttons
- Primary: `.btn-primary` uses `--accent` background with `--text-on-accent` ink and explicit `160ms cubic-bezier(0.22, 1, 0.36, 1)` hover transitions.
- Secondary: `.btn-ghost` and `.btn-sm` use elevated `--surface-2` with subtle hairline borders; `.btn-danger` uses translucent crimson resting state and `--danger-hover` on hover.

### Cards & Containers
- `.card`, `.now-card`, `.song-row`, `.qrow`, and `.obs-tile` share consistent radius tokens (`--radius-md`, `--radius-lg`) and hairline borders without heavy blur filters.
- `.lang-switch`, `.tabs`, and `.seg-filter` use compact segmented controls rather than bordered button walls.

### Inputs
- `.input` and `.textarea` meet `44px` minimum height, highlight with `--accent` border on focus, expose visible `:focus-visible` rings (`--focus-ring`), and support password-manager autofill on the operator login form (`autocomplete="username"` / `autocomplete="current-password"`).

## Do's and Don'ts

### Do
- Keep every visual value centralized in `public/tokens.css`.
- Use crisp inline SVG icons (`stroke="currentColor"`) and respect `prefers-reduced-motion`.
- Create dynamic DOM nodes safely with `document.createElement` / `textContent` (zero `innerHTML`).

### Don't
- Never use emoji characters as UI icons.
- Never use `transition: all` or text smaller than `13px` above the fold.
- Never expose host-only `keyNote` or hidden songs on the public `/` surface.
- Never render mixed bilingual labels in a single active locale.
