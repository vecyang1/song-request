import crypto from 'node:crypto';
import { RESERVED_SLUGS, MIME_TYPES } from '../config.mjs';

const TIP_LINK_PROVIDERS = new Set(['buymeacoffee', 'kofi', 'paypal', 'stripe', 'venmo', 'custom']);
const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const PII_KEY_RE = /^(email|e_mail|phone|mobile|tel|nickname|requester|message|note|notes|keyword|query|search_text|hostkey|host_key|password|token|secret|cookie|clientid|client_id|ip|ip_address|sheet_name|filename|lyrics)$/i;

export function shortId(prefix = 'id') {
  return prefix + crypto.randomBytes(5).toString('hex');
}

export function uuid() {
  return crypto.randomUUID();
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value ?? '')).digest('hex');
}

export function clean(value, max = 120) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function cleanMultiline(value, max = 40000) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

export function cleanUrl(value, max = 500) {
  const s = clean(value, max);
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return '';
}

export function cleanHttpsUrl(value, max = 300) {
  const s = clean(value, max);
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return '';
    return u.toString().slice(0, max);
  } catch {
    return '';
  }
}

export function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function safeId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

export function normalizeSlug(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
}

export function validateSlug(value, { allowDefault = false } = {}) {
  const slug = normalizeSlug(value);
  if (!slug) return { ok: false, code: 'slug_required', slug: '' };
  if (allowDefault && slug === 'default') return { ok: true, slug };
  if (slug.length < 3 || slug.length > 32) {
    return { ok: false, code: 'slug_length', slug };
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/.test(slug) || slug.includes('--')) {
    return { ok: false, code: 'slug_invalid', slug };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { ok: false, code: 'slug_reserved', slug };
  }
  return { ok: true, slug };
}

export function safeSlug(value, opts) {
  return validateSlug(value, opts).ok;
}

export function timingSafeMatch(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function normalizeEmail(value) {
  const s = clean(String(value ?? ''), 254).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
}

export function normalizeLocale(value, fallback = 'zh') {
  const s = clean(String(value ?? ''), 12).toLowerCase().slice(0, 2);
  if (s === 'zh' || s === 'en' || s === 'ja') return s;
  return fallback;
}

export function normalizeTheme(value, fallback = 'light') {
  const s = clean(String(value ?? ''), 16).toLowerCase();
  if (s === 'light' || s === 'dark' || s === 'system') return s;
  return fallback;
}

export function normalizeTimezone(value, fallback = 'Asia/Shanghai') {
  const s = clean(String(value ?? ''), 64);
  if (!s) return fallback;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: s });
    return s;
  } catch {
    return fallback;
  }
}

export function normalizeTipLinks(raw) {
  let list = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw); } catch { list = []; }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const url = cleanHttpsUrl(item.url || '', 300);
    if (!url) continue;
    const provRaw = clean(String(item.provider || 'custom'), 24).toLowerCase();
    const provider = TIP_LINK_PROVIDERS.has(provRaw) ? provRaw : 'custom';
    const label = clean(String(item.label || ''), 24) || provider;
    out.push({ provider, label, url });
    if (out.length >= 4) break;
  }
  return out;
}

export function detectImageMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export function detectSheetType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 5) return null;
  if (buf.toString('ascii', 0, 5) === '%PDF-') {
    return { mime: 'application/pdf', ext: '.pdf' };
  }
  const img = detectImageMime(buf);
  if (img === 'image/png') return { mime: 'image/png', ext: '.png' };
  if (img === 'image/jpeg') return { mime: 'image/jpeg', ext: '.jpg' };
  if (img === 'image/webp') return { mime: 'image/webp', ext: '.webp' };
  return null;
}

export function normalizeSheetMeta(sh) {
  if (!sh || !safeId(sh.id)) return null;
  const ext = ['.pdf', '.png', '.jpg', '.webp'].includes(sh.ext) ? sh.ext : '.png';
  const mime = sh.mime || MIME_TYPES[ext] || 'application/octet-stream';
  return {
    id: sh.id,
    name: clean(sh.name || sh.file_name || sh.id + ext, 120),
    mime,
    ext,
    size: Number(sh.size ?? sh.size_bytes) || 0,
    uploadedAt: typeof (sh.uploadedAt || sh.uploaded_at) === 'string'
      ? (sh.uploadedAt || sh.uploaded_at)
      : new Date().toISOString(),
  };
}

export function normalizeSongInput(s) {
  const rawSheets = Array.isArray(s?.sheets) ? s.sheets.map(normalizeSheetMeta).filter(Boolean) : [];
  return {
    id: typeof s?.id === 'string' && safeId(s.id) ? s.id : shortId('s'),
    title: clean(s?.title, 60),
    artist: clean(s?.artist || '', 40),
    tag: clean(s?.tag || '', 12),
    keyNote: clean(s?.keyNote ?? s?.key_note ?? '', 60),
    bpm: clean(String(s?.bpm ?? ''), 12),
    chordProgression: clean(s?.chordProgression ?? s?.chord_progression ?? '', 240),
    lyrics: cleanMultiline(s?.lyrics || '', 40000),
    externalTabUrl: cleanUrl(s?.externalTabUrl ?? s?.external_tab_url ?? ''),
    sheets: rawSheets,
    enabled: s?.enabled !== false && s?.enabled !== 0 && String(s?.enabled).toLowerCase() !== 'false',
  };
}

export function parseBatchLines(text) {
  const entries = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('|').map((p) => p.trim());
    const main = parts[0] || '';
    const tag = parts[1] || '';
    const keyNote = parts[2] || '';
    let title = main;
    let artist = '';
    const sepMatch = main.match(/\s+[-—–]\s+/);
    if (sepMatch) {
      const idx = sepMatch.index;
      title = main.slice(0, idx).trim();
      artist = main.slice(idx + sepMatch[0].length).trim();
    }
    if (!title) continue;
    entries.push({
      title: clean(title, 60),
      artist: clean(artist, 40),
      tag: clean(tag || '流行', 12) || '流行',
      keyNote: clean(keyNote, 60),
      enabled: true,
    });
  }
  return entries;
}

// RFC 4180 CSV parser handling UTF-8 BOM, quoted commas, and escaped quotes.
export function parseCsvRows(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

const CSV_HEADER_MAP = {
  title: 'title',
  song: 'title',
  name: 'title',
  歌名: 'title',
  曲名: 'title',
  artist: 'artist',
  singer: 'artist',
  原唱: 'artist',
  歌手: 'artist',
  tag: 'tag',
  genre: 'tag',
  category: 'tag',
  分类: 'tag',
  标签: 'tag',
  keynote: 'keyNote',
  key_note: 'keyNote',
  key: 'keyNote',
  调式: 'keyNote',
  调性: 'keyNote',
  bpm: 'bpm',
  tempo: 'bpm',
  chordprogression: 'chordProgression',
  chord_progression: 'chordProgression',
  chords: 'chordProgression',
  和弦: 'chordProgression',
  和弦走向: 'chordProgression',
  lyrics: 'lyrics',
  chordpro: 'lyrics',
  歌词: 'lyrics',
  externaltaburl: 'externalTabUrl',
  external_tab_url: 'externalTabUrl',
  taburl: 'externalTabUrl',
  谱面链接: 'externalTabUrl',
  enabled: 'enabled',
  visible: 'enabled',
  可点: 'enabled',
};

export function parseCsvSongs(rawText) {
  const rows = parseCsvRows(rawText);
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => {
    const key = h.trim().toLowerCase().replace(/\s+/g, '');
    return CSV_HEADER_MAP[key] || null;
  });
  if (!headers.includes('title')) return [];
  const entries = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      const col = headers[j];
      if (!col) continue;
      obj[col] = r[j] !== undefined ? r[j].trim() : '';
    }
    if (!obj.title) continue;
    const enabledRaw = String(obj.enabled ?? '').trim().toLowerCase();
    const enabled = !['0', 'false', 'no', 'off', 'hidden', '否'].includes(enabledRaw);
    entries.push({
      title: clean(obj.title, 60),
      artist: clean(obj.artist || '', 40),
      tag: clean(obj.tag || '流行', 12) || '流行',
      keyNote: clean(obj.keyNote || '', 60),
      bpm: clean(obj.bpm || '', 12),
      chordProgression: clean(obj.chordProgression || '', 240),
      lyrics: cleanMultiline(obj.lyrics || '', 40000),
      externalTabUrl: cleanUrl(obj.externalTabUrl || ''),
      enabled,
    });
  }
  return entries;
}

// Neutralizes spreadsheet formula injection (=, +, -, @, TAB, CR) before RFC 4180 quoting.
export function escapeCsvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (CSV_FORMULA_PREFIX_RE.test(s)) {
    s = "'" + s;
  }
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

export function serializeCsv(headers, rows, { bom = true } = {}) {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return (bom ? '\uFEFF' : '') + lines.join('\r\n') + '\r\n';
}

export function serializeSongsCsv(songs) {
  const headers = ['title', 'artist', 'tag', 'keyNote', 'bpm', 'chordProgression', 'externalTabUrl', 'enabled'];
  const rows = (Array.isArray(songs) ? songs : []).map((s) => [
    s.title || '',
    s.artist || '',
    s.tag || '',
    s.keyNote ?? s.key_note ?? '',
    s.bpm || '',
    s.chordProgression ?? s.chord_progression ?? '',
    s.externalTabUrl ?? s.external_tab_url ?? '',
    s.enabled !== false && s.enabled !== 0 ? 'true' : 'false',
  ]);
  return serializeCsv(headers, rows, { bom: true });
}

// Strips any PII-shaped keys or strings (emails, long free-text) from analytics event properties.
export function sanitizeAnalyticsProps(raw, allowKeys = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 16) break;
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(k)) continue;
    if (PII_KEY_RE.test(k)) continue;
    if (allowKeys && !allowKeys.has(k)) continue;
    if (typeof v === 'boolean') {
      out[k] = v;
      count += 1;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = Math.round(v * 1000) / 1000;
      count += 1;
    } else if (typeof v === 'string') {
      const cleaned = clean(v, 64);
      if (cleaned.includes('@') && /\S+@\S+\.\S+/.test(cleaned)) continue;
      out[k] = cleaned;
      count += 1;
    }
  }
  return out;
}

export function normalizeRedeemCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function generateRedeemCode(prefix = 'SR') {
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const bytes = crypto.randomBytes(12);
  let body = '';
  for (let i = 0; i < 12; i++) {
    body += alphabet[bytes[i] % alphabet.length];
  }
  return `${prefix}-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
}
