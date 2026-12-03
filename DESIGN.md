---
name: Song Request — Acoustic Dusk & Dali Daylight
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
  outline: '#9499ab'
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

Song Request pairs two high-contrast, minimalist surfaces engineered for outdoor live busking across both dusk and afternoon sun:

- **Dark Stage (`:root`, default)**: Deep obsidian ground (`--bg`) with elevated charcoal cards and warm acoustic amber accents for evening sets without glare.
- **Dali Warm Daylight (`:root[data-theme="light"]`)**: Warm limestone paper ground with crisp white containers and deep terracotta-amber accents (`>= 5:1` contrast) for bright outdoor sun readability.

Executable CSS token authority lives exclusively in `public/tokens.css`, consumed by `public/style.css` and switched early by `public/theme.js` (`localStorage['sr_theme']` -> stage `settings.defaultTheme` -> `dark`).

## Colors

All color tokens are defined once in `public/tokens.css` (`:root` and `:root[data-theme="light"]`) and referenced via CSS custom properties in `public/style.css`:

- **Surfaces & Hairlines**: Unified container cards (`--surface-1`) with subtle inner dividers (`--hairline`) eliminate per-row boxed clutter across long setlists. White QR framing (`--surface-qr`) ensures reliable camera scanning in both themes.
- **Text & Contrast**: Primary ink (`--text-primary`) exceeds 16:1 contrast on both surfaces; secondary (`--text-secondary`) and muted (`--text-muted`) exceed WCAG AA (`>= 5.8:1`).
- **Semantic Accents**: `--accent` and `--accent-text` mark primary sheet CTAs, active controls, and host-only Capo/Key teleprompter badges; `--live` / `--live-text` indicate Now Playing; `--ok` / `--ok-text` indicate open requests and healthy probes; `--danger` / `--danger-hover` mark destructive actions.

## Typography

- **Font Family**: Single system UI sans stack (`--font-sans`) covering Simplified Chinese, English, and Japanese with zero webfont download latency on outdoor 4G connections.
- **3-Size Body Scale**: `--text-sm` (`13px` legibility floor), `--text-base` (`15px` titles, inputs, buttons), `--text-lg` (`18px` headings and stat figures), plus compact display `h1` (`--text-display`, `22px`).
- **Numeric Rhythm**: Queue ranks, song counts, latency readings, and uptime values use `.tabular` (`font-variant-numeric: tabular-nums`).
- **Strict Single-Language i18n**: `public/i18n.js` renders concise, strict single-language copy for `zh` (default), `en`, and `ja` with zero bilingual parentheticals.

## Layout & Spacing

- **Above-the-Fold Priority**: `/` merges header status and Now Playing into a single compact live strip plus inline-count search so 6+ songs appear immediately above the fold on `390x844` mobile. `/host` collapses observability into a 48px live strip (`#obsToggle`) that expands on tap into full diagnostics (`#obsDrawer`).
- **Hairline Lists**: Both `/` and `/host` Song Manager use unified hairline-divided lists instead of repeated bordered cards or repeated primary button walls.
- **Touch Floor**: All interactive controls enforce `--touch-min: 44px` minimum hit target with zero horizontal overflow.

## Components

### Buttons
- Primary: Reserved for the single confirmation CTA inside bottom sheets and settings save (`.btn-primary` with `--accent` background and `--text-on-accent` ink).
- Row Actions: `/` uses a subtle `30px` circular ghost `+` icon inside a `44x44px` hit box; `/host` uses a native iOS-style toggle switch (`role="switch"`) per song row and moves edit/delete cleanly into the Edit Bottom Sheet.

### Cards & Containers
- `.song-list` groups hairline-divided `.song-row` / `.host-song-row` items cleanly.
- `.sheet` slides up as a bottom sheet on mobile (`border-radius: var(--radius-sheet)`) with a subtle top grabber bar; on `/` it optionally transitions into a post-request Tip QR confirmation when a tip code is configured.

### Inputs
- `.input` and `.textarea` enforce `44px` minimum height, highlight with `--accent` border on focus, expose `:focus-visible` rings (`--focus-ring`), use `inputmode="numeric"` for numeric limits, and support password-manager autofill on the operator login form.

## Do's and Don'ts

### Do
- Keep every visual value centralized in `public/tokens.css`.
- Use crisp inline SVG icons (`stroke="currentColor"`) and respect `prefers-reduced-motion`.
- Create dynamic DOM nodes safely with `document.createElement` / `textContent` (zero `innerHTML`).

### Don't
- Never use emoji characters as UI icons or decorative hero banners above song lists.
- Never use `transition: all`, raw color/motion literals outside `public/tokens.css`, or text smaller than `13px` above the fold.
- Never expose host-only `keyNote` or hidden songs on the public `/` surface.
- Never render mixed bilingual labels in a single active locale.
