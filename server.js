#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const SEED_SONGS_FILE = path.join(ROOT, 'data', 'songs.json');
const SAMPLE_SONGS_FILE = path.join(ROOT, 'data', 'songs.sample.json');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const SONGS_FILE = path.join(DATA_DIR, 'songs.json');
const QUEUE_FILE = path.join(DATA_DIR, 'queue.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const WISHLIST_FILE = path.join(DATA_DIR, 'wishlist.json');
const SHEETS_DIR = path.join(DATA_DIR, 'sheets');
const TIP_FILE = path.join(DATA_DIR, 'tip.png');

const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '2.0.0';
  } catch (_) {
    return '2.0.0';
  }
})();

const PORT = Number(process.env.PORT) || 3000;
const BIND = process.env.BIND || '0.0.0.0';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const ENV_HOST_KEY = clean(process.env.HOST_KEY || '', 128);
const DEFAULT_MAX_PER_USER = clampInt(process.env.MAX_PER_USER || process.env.MAX_PENDING, 1, 10, 3);
const MAX_WAITING = clampInt(process.env.MAX_WAITING, 5, 500, 80);
const BODY_LIMIT = 512 * 1024;
const TIP_MAX_BYTES = 2 * 1024 * 1024;
const TIP_JSON_LIMIT = Math.ceil(TIP_MAX_BYTES * 1.45) + 4096;
const SHEET_MAX_BYTES = 15 * 1024 * 1024;
const SESSION_COOKIE = 'sr_session';
const SESSION_TTL_SEC = 30 * 24 * 60 * 60;
const STARTED_AT = Date.now();

let qrcode = null;
try { qrcode = require('qrcode'); } catch (_) { qrcode = null; }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bcmap': 'application/octet-stream',
};

let songs = [];
let queue = [];
let wishlist = [];
let accepting = true;
let hostKey = '';
let pinSeq = 0;
let settings = {
  stageName: '',
  tipPrompt: '',
  maxPerUser: DEFAULT_MAX_PER_USER,
  fairQueue: true,
  defaultTheme: 'light',
};
let tipMeta = { hasTip: false, updatedAt: null, mime: 'image/png', size: 0 };

const clients = new Set();
const wishlistRate = new Map();

function shortId(prefix) {
  return prefix + crypto.randomBytes(5).toString('hex');
}

function clean(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiline(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

function cleanUrl(value) {
  const s = clean(value, 500);
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return '';
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function safeId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

function timingSafeMatch(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function sessionSecret() {
  return crypto.createHmac('sha256', hostKey || 'fallback').update('sr-session-v1').digest();
}

function ownerTagOf(clientId) {
  if (!clientId) return '';
  return crypto
    .createHmac('sha256', sessionSecret())
    .update('client:' + clientId)
    .digest('hex')
    .slice(0, 10);
}

function signSessionToken(expSec) {
  const payload = String(expSec);
  const sig = crypto.createHmac('sha256', sessionSecret()).update('host:' + payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const expStr = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^\d+$/.test(expStr)) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return false;
  const expected = crypto.createHmac('sha256', sessionSecret()).update('host:' + expStr).digest('base64url');
  return timingSafeMatch(sig, expected);
}

function parseCookies(req) {
  const raw = req.headers.cookie;
  const map = {};
  if (!raw || typeof raw !== 'string') return map;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try { map[k] = decodeURIComponent(v); } catch (_) { map[k] = v; }
    }
  }
  return map;
}

function isSecureRequest(req) {
  if (req.socket && req.socket.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  if (PUBLIC_URL.startsWith('https://')) {
    const host = String(req.headers.host || '').toLowerCase();
    if (host && !host.startsWith('127.0.0.1') && !host.startsWith('localhost')) return true;
  }
  return false;
}

function makeSessionCookie(req, clear = false) {
  const parts = clear
    ? [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
    : [
        `${SESSION_COOKIE}=${signSessionToken(Math.floor(Date.now() / 1000) + SESSION_TTL_SEC)}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Lax',
        `Max-Age=${SESSION_TTL_SEC}`,
      ];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

function extractExplicitHostKey(req, url) {
  const qKey = clean(url.searchParams.get('key') || '', 128);
  const qHost = clean(url.searchParams.get('host') || '', 128);
  const hKey = clean(req.headers['x-host-key'] || '', 128);
  const magicHost = qHost && qHost !== '1' ? qHost : '';
  return hKey || qKey || magicHost;
}

function extractClientId(req, url, body) {
  return (
    clean(req.headers['x-client-id'] || '', 64) ||
    clean((body && body.clientId) || '', 64) ||
    clean(url.searchParams.get('clientId') || '', 64)
  );
}

function authStatus(req, url) {
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE] && verifySessionToken(cookies[SESSION_COOKIE])) {
    return { ok: true, via: 'cookie' };
  }
  const explicit = extractExplicitHostKey(req, url);
  if (explicit) {
    if (timingSafeMatch(explicit, hostKey)) return { ok: true, via: 'key' };
    return { ok: false, code: 403 };
  }
  return { ok: false, code: 401 };
}

function requireHost(req, res, url) {
  const st = authStatus(req, url);
  if (st.ok) return true;
  json(res, st.code, { code: 'invalid_key', error: '主持人密钥不正确' });
  return false;
}

function detectImageMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

function detectSheetType(buf) {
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

function refreshTipMeta() {
  try {
    const stat = fs.statSync(TIP_FILE);
    if (!stat.isFile() || stat.size === 0) {
      tipMeta = { hasTip: false, updatedAt: null, mime: 'image/png', size: 0 };
      return tipMeta;
    }
    const fd = fs.openSync(TIP_FILE, 'r');
    const head = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, head, 0, 16, 0);
    fs.closeSync(fd);
    const mime = detectImageMime(head.subarray(0, bytesRead)) || 'image/png';
    tipMeta = {
      hasTip: true,
      updatedAt: Math.floor(stat.mtimeMs),
      mime,
      size: stat.size,
    };
  } catch (_) {
    tipMeta = { hasTip: false, updatedAt: null, mime: 'image/png', size: 0 };
  }
  return tipMeta;
}

function writeAtomicSync(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function writeAtomicAsync(file, data, label) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFile(tmp, data, (err) => {
    if (err) {
      console.error(`Failed to write ${label}:`, err.message);
      return;
    }
    fs.rename(tmp, file, (renameErr) => {
      if (renameErr) {
        console.error(`Failed to commit ${label}:`, renameErr.message);
        fs.unlink(tmp, () => {});
      }
    });
  });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`Failed to read ${path.basename(file)}, using defaults:`, err.message);
    return fallback;
  }
}

function seedSongsIfNeeded() {
  if (fs.existsSync(SONGS_FILE)) return;
  const source = fs.existsSync(SEED_SONGS_FILE) ? SEED_SONGS_FILE : SAMPLE_SONGS_FILE;
  if (source !== SONGS_FILE && fs.existsSync(source)) {
    try {
      const seedData = fs.readFileSync(source);
      writeAtomicSync(SONGS_FILE, seedData);
    } catch (err) {
      console.error('Failed to seed songs.json:', err.message);
    }
  }
}

function normalizeSheet(sh) {
  if (!sh || !safeId(sh.id)) return null;
  const ext = ['.pdf', '.png', '.jpg', '.webp'].includes(sh.ext) ? sh.ext : '.png';
  const mime = sh.mime || MIME[ext] || 'application/octet-stream';
  return {
    id: sh.id,
    name: clean(sh.name || sh.id + ext, 120),
    mime,
    ext,
    size: Number(sh.size) || 0,
    uploadedAt: typeof sh.uploadedAt === 'string' ? sh.uploadedAt : new Date().toISOString(),
  };
}

function normalizeSong(s) {
  const rawSheets = Array.isArray(s.sheets) ? s.sheets.map(normalizeSheet).filter(Boolean) : [];
  return {
    id: typeof s.id === 'string' && safeId(s.id) ? s.id : shortId('s'),
    title: clean(s.title, 60),
    artist: clean(s.artist || '', 40),
    tag: clean(s.tag || '', 12),
    keyNote: clean(s.keyNote || '', 60),
    bpm: clean(String(s.bpm || ''), 12),
    chordProgression: clean(s.chordProgression || '', 240),
    lyrics: cleanMultiline(s.lyrics || '', 40000),
    externalTabUrl: cleanUrl(s.externalTabUrl || ''),
    sheets: rawSheets,
    enabled: s.enabled !== false,
  };
}

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(SHEETS_DIR, { recursive: true });
  seedSongsIfNeeded();

  const rawSongs = readJson(SONGS_FILE, []);
  songs = (Array.isArray(rawSongs) ? rawSongs : [])
    .filter((s) => s && typeof s.title === 'string' && s.title.trim())
    .map(normalizeSong);

  const saved = readJson(QUEUE_FILE, null);
  if (saved && typeof saved === 'object') {
    const savedKey = typeof saved.hostKey === 'string' && saved.hostKey ? saved.hostKey : shortId('k');
    hostKey = ENV_HOST_KEY || savedKey;
    accepting = saved.accepting !== false;
    queue = Array.isArray(saved.queue) ? saved.queue.filter((r) => r && r.id && r.title) : [];
    for (const r of queue) {
      if (typeof r.pinOrder === 'number' && r.pinOrder > pinSeq) pinSeq = r.pinOrder;
    }
  } else {
    hostKey = ENV_HOST_KEY || shortId('k');
  }

  const savedSettings = readJson(SETTINGS_FILE, null);
  if (savedSettings && typeof savedSettings === 'object') {
    const dt = savedSettings.defaultTheme;
    const maxP = savedSettings.maxPerUser !== undefined ? savedSettings.maxPerUser : savedSettings.maxPending;
    settings = {
      stageName: clean(savedSettings.stageName || '', 40),
      tipPrompt: clean(savedSettings.tipPrompt || '', 80),
      maxPerUser: clampInt(maxP, 1, 10, DEFAULT_MAX_PER_USER),
      fairQueue: savedSettings.fairQueue !== false,
      defaultTheme: dt === 'light' || dt === 'system' || dt === 'dark' ? dt : 'light',
    };
  }

  const rawWishes = readJson(WISHLIST_FILE, []);
  wishlist = Array.isArray(rawWishes) ? rawWishes.filter((w) => w && w.id && w.title) : [];

  refreshTipMeta();
}

let saveTimer = null;
function queuePayload() {
  return JSON.stringify({ hostKey, accepting, queue }, null, 2);
}

function persist() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writeAtomicAsync(QUEUE_FILE, queuePayload(), 'queue.json');
  }, 100);
}

function persistSongs() {
  const payload = JSON.stringify(
    songs.map(({ id, title, artist, tag, keyNote, bpm, chordProgression, lyrics, externalTabUrl, sheets, enabled }) => ({
      id,
      title,
      artist,
      tag,
      keyNote,
      bpm,
      chordProgression,
      lyrics,
      externalTabUrl,
      sheets,
      enabled,
    })),
    null,
    2
  ) + '\n';
  writeAtomicAsync(SONGS_FILE, payload, 'songs.json');
}

function persistSettings() {
  const payload = JSON.stringify(settings, null, 2) + '\n';
  writeAtomicAsync(SETTINGS_FILE, payload, 'settings.json');
}

function persistWishlist() {
  const payload = JSON.stringify(wishlist, null, 2) + '\n';
  writeAtomicAsync(WISHLIST_FILE, payload, 'wishlist.json');
}

// ── Fair Round-Robin Queue Engine ──
function orderedWaitingItems() {
  const waiting = queue.filter((r) => r.status === 'waiting');
  const pinned = waiting
    .filter((r) => r.pinned)
    .sort((a, b) => (a.pinOrder || 0) - (b.pinOrder || 0) || (a.createdAt || 0) - (b.createdAt || 0));

  const unpinned = waiting.filter((r) => !r.pinned);
  if (!settings.fairQueue) {
    unpinned.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    return [
      ...pinned.map((item) => ({ item, round: 0 })),
      ...unpinned.map((item) => ({ item, round: 1 })),
    ];
  }

  const playingItem = queue.find((r) => r.status === 'playing');
  const playingClient = playingItem && playingItem.clientId ? playingItem.clientId : '';

  const byClient = new Map();
  const sortedByTime = [...unpinned].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const withRound = [];
  for (const item of sortedByTime) {
    const cid = item.clientId || ('anon_' + item.id);
    const seen = byClient.get(cid) || 0;
    const offset = cid === playingClient ? 1 : 0;
    const round = offset + seen;
    byClient.set(cid, seen + 1);
    withRound.push({ item, round });
  }
  withRound.sort((a, b) => a.round - b.round || (a.item.createdAt || 0) - (b.item.createdAt || 0));

  return [
    ...pinned.map((item) => ({ item, round: 0 })),
    ...withRound,
  ];
}

function positionInfoMap() {
  const ordered = orderedWaitingItems();
  const map = new Map();
  ordered.forEach((entry, idx) => {
    map.set(entry.item.id, { position: idx + 1, round: entry.round + 1 });
  });
  return { ordered, map };
}

function positionOf(id) {
  const { map } = positionInfoMap();
  const info = map.get(id);
  return info ? info.position : null;
}

function resolveSongForQueueItem(item) {
  if (item.songId) {
    const liveSong = songs.find((s) => s.id === item.songId);
    if (liveSong) return liveSong;
  }
  if (item.title) {
    const norm = item.title.trim().toLowerCase();
    const byTitle = songs.find((s) => (s.title || '').trim().toLowerCase() === norm);
    if (byTitle) return byTitle;
  }
  return null;
}

function resolveKeyNote(item) {
  const liveSong = resolveSongForQueueItem(item);
  if (liveSong) return liveSong.keyNote || '';
  return item.keyNote || '';
}

function publicNowPlaying() {
  const item = queue.find((r) => r.status === 'playing');
  if (!item) return null;
  return {
    id: item.id,
    songId: item.songId || '',
    title: item.title,
    artist: item.artist || '',
    requester: item.nickname || '',
    nickname: item.nickname || '',
    note: item.message || '',
    message: item.message || '',
    ownerTag: ownerTagOf(item.clientId || ''),
    startedAt: item.startedAt || item.createdAt || null,
  };
}

function hostNowPlaying() {
  const item = queue.find((r) => r.status === 'playing');
  if (!item) return null;
  const s = resolveSongForQueueItem(item);
  return {
    id: item.id,
    songId: item.songId || '',
    title: item.title,
    artist: item.artist || '',
    keyNote: resolveKeyNote(item),
    bpm: s ? s.bpm : '',
    hasStageContent: !!(s && (s.lyrics || s.chordProgression || (s.sheets && s.sheets.length))),
    requester: item.nickname || '',
    nickname: item.nickname || '',
    note: item.message || '',
    message: item.message || '',
    ownerTag: ownerTagOf(item.clientId || ''),
    startedAt: item.startedAt || item.createdAt || null,
  };
}

// Public audience catalog: ONLY enabled songs, ZERO private stage fields
function audienceSongOptions() {
  return songs
    .filter((s) => s.enabled !== false)
    .map((s) => ({ id: s.id, title: s.title, artist: s.artist, tag: s.tag }));
}

// Host catalog summary (lean for SSE; full lyrics fetched via GET /api/songs/:id)
function hostSongSummary(s) {
  return {
    id: s.id,
    title: s.title,
    artist: s.artist,
    tag: s.tag,
    keyNote: s.keyNote || '',
    bpm: s.bpm || '',
    chordProgression: s.chordProgression || '',
    externalTabUrl: s.externalTabUrl || '',
    hasLyrics: !!(s.lyrics && s.lyrics.length > 0),
    hasChords: !!(s.chordProgression && s.chordProgression.length > 0),
    sheetCount: Array.isArray(s.sheets) ? s.sheets.length : 0,
    sheets: Array.isArray(s.sheets) ? s.sheets : [],
    enabled: s.enabled !== false,
  };
}

function hostSongDetail(s) {
  return {
    ...hostSongSummary(s),
    lyrics: s.lyrics || '',
  };
}

function sortedWishlist() {
  return [...wishlist].sort((a, b) => {
    const sa = a.status === 'pending' ? 0 : 1;
    const sb = b.status === 'pending' ? 0 : 1;
    if (sa !== sb) return sa - sb;
    if ((b.votes || 0) !== (a.votes || 0)) return (b.votes || 0) - (a.votes || 0);
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
}

function clientCounts() {
  let audienceClients = 0;
  let hostClients = 0;
  for (const c of clients) {
    if (c.host) hostClients += 1;
    else audienceClients += 1;
  }
  return { total: clients.size, audienceClients, hostClients };
}

function uptimeSec() {
  return Math.floor((Date.now() - STARTED_AT) / 1000);
}

function activeCountForClient(clientId) {
  if (!clientId) return 0;
  return queue.filter(
    (r) => r.clientId === clientId && (r.status === 'waiting' || r.status === 'playing')
  ).length;
}

function publicSettings() {
  return {
    stageName: settings.stageName,
    tipPrompt: settings.tipPrompt,
    maxPerUser: settings.maxPerUser,
    maxPending: settings.maxPerUser,
    fairQueue: settings.fairQueue,
    defaultTheme: settings.defaultTheme,
  };
}

function audienceState(clientId) {
  const { ordered, map } = positionInfoMap();
  const publicQueue = ordered.map(({ item, round }, idx) => ({
    position: idx + 1,
    id: item.id,
    songId: item.songId || '',
    title: item.title,
    artist: item.artist || '',
    requester: item.nickname || '',
    nickname: item.nickname || '',
    note: item.message || '',
    message: item.message || '',
    ownerTag: ownerTagOf(item.clientId || ''),
    createdAt: item.createdAt,
    pinned: !!item.pinned,
    round: round + 1,
  }));

  const mine = queue
    .filter((r) => clientId && r.clientId === clientId && (r.status === 'waiting' || r.status === 'playing'))
    .map((r) => {
      const posInfo = map.get(r.id);
      return {
        id: r.id,
        songId: r.songId || '',
        title: r.title,
        artist: r.artist || '',
        requester: r.nickname || '',
        note: r.message || '',
        status: r.status,
        position: posInfo ? posInfo.position : null,
      };
    })
    .sort((a, b) => {
      if (a.status === 'playing' && b.status !== 'playing') return -1;
      if (b.status === 'playing' && a.status !== 'playing') return 1;
      return (a.position || 999) - (b.position || 999);
    });

  const tip = refreshTipMeta();
  return {
    type: 'state',
    accepting,
    nowPlaying: publicNowPlaying(),
    queue: publicQueue,
    waitingCount: publicQueue.length,
    maxPerUser: settings.maxPerUser,
    fairQueue: settings.fairQueue,
    ownerTag: ownerTagOf(clientId),
    songs: audienceSongOptions(),
    mine,
    hasTip: tip.hasTip,
    tipUpdatedAt: tip.updatedAt,
    settings: publicSettings(),
  };
}

function hostState(req) {
  const counts = clientCounts();
  const tip = refreshTipMeta();
  const enabledCount = songs.filter((s) => s.enabled !== false).length;
  const { ordered, map } = positionInfoMap();
  const playingItem = queue.find((r) => r.status === 'playing');
  const finishedItems = queue
    .filter((r) => r.status === 'done' || r.status === 'skipped' || r.status === 'cancelled')
    .sort((a, b) => (b.finishedAt || b.createdAt || 0) - (a.finishedAt || a.createdAt || 0));

  const formatHostRow = (r) => {
    const s = resolveSongForQueueItem(r);
    const posInfo = map.get(r.id);
    return {
      id: r.id,
      songId: r.songId || '',
      title: r.title,
      artist: r.artist || '',
      keyNote: resolveKeyNote(r),
      bpm: s ? s.bpm : '',
      hasLyrics: !!(s && s.lyrics && s.lyrics.length > 0),
      sheetCount: s && Array.isArray(s.sheets) ? s.sheets.length : 0,
      requester: r.nickname || '',
      nickname: r.nickname || '',
      note: r.message || '',
      message: r.message || '',
      status: r.status,
      pinned: !!r.pinned,
      createdAt: r.createdAt,
      startedAt: r.startedAt || null,
      position: posInfo ? posInfo.position : null,
      round: posInfo ? posInfo.round : null,
    };
  };

  const hostQueue = [
    ...(playingItem ? [formatHostRow(playingItem)] : []),
    ...ordered.map((e) => formatHostRow(e.item)),
    ...finishedItems.map(formatHostRow),
  ];

  const wishes = sortedWishlist();
  const pendingWishes = wishes.filter((w) => w.status === 'pending').length;

  return {
    type: 'state',
    accepting,
    nowPlaying: hostNowPlaying(),
    songs: songs.map(hostSongSummary),
    queue: hostQueue,
    wishlist: wishes,
    settings: {
      ...publicSettings(),
      accepting,
    },
    stats: {
      version: PKG_VERSION,
      uptimeSec: uptimeSec(),
      clients: counts.total,
      audienceClients: counts.audienceClients,
      hostClients: counts.hostClients,
      songCount: songs.length,
      enabledSongCount: enabledCount,
      hiddenSongCount: songs.length - enabledCount,
      queueCount: queue.length,
      waitingCount: ordered.length,
      pendingWishCount: pendingWishes,
      hasTip: tip.hasTip,
      tipUpdatedAt: tip.updatedAt,
      publicUrl: PUBLIC_URL || (req ? audienceUrl(req) : ''),
    },
  };
}

function writeEvent(res, obj) {
  try {
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
  } catch (_) {}
}

function broadcast() {
  for (const c of clients) {
    writeEvent(c.res, c.host ? hostState(c.req) : audienceState(c.clientId));
  }
}

function broadcastHosts() {
  for (const c of clients) {
    if (c.host) writeEvent(c.res, hostState(c.req));
  }
}

function json(res, code, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let rejected = false;
    req.on('data', (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > limit) {
        rejected = true;
        const err = new Error('payload too large');
        err.code = 'TOO_LARGE';
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!rejected) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!rejected) reject(err);
    });
  });
}

async function readJsonBody(req, limit = BODY_LIMIT) {
  const buf = await readRawBody(req, limit);
  if (!buf.length) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    const err = new Error('invalid json');
    err.code = 'INVALID_JSON';
    throw err;
  }
}

function audienceUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  return `${proto}://${req.headers.host || `localhost:${PORT}`}`;
}

function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const info of ifaces[name] || []) {
      if (info.family === 'IPv4' && !info.internal) out.push(info.address);
    }
  }
  return out;
}

function findRequest(id) {
  return queue.find((r) => r.id === id) || null;
}

function nextTopPinOrder() {
  const minCurrent = queue.reduce(
    (min, r) => (r.pinned && typeof r.pinOrder === 'number' ? Math.min(min, r.pinOrder) : min),
    0
  );
  return minCurrent - 1;
}

function parseBatchLines(text) {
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

function importSongs(entries, mode = 'merge') {
  const normalized = (Array.isArray(entries) ? entries : [])
    .filter((s) => s && typeof s.title === 'string' && s.title.trim())
    .map((s) => normalizeSong(s));

  if (mode === 'replace') {
    const seen = new Set();
    const next = [];
    for (const entry of normalized) {
      const k = `${entry.title.toLowerCase()}::${entry.artist.toLowerCase()}`;
      if (seen.has(k)) continue;
      seen.add(k);
      next.push(entry);
    }
    songs = next;
    persistSongs();
    return { added: songs.length, updated: 0, skipped: normalized.length - songs.length, total: songs.length };
  }

  let added = 0;
  let updated = 0;
  let skipped = 0;
  for (const entry of normalized) {
    const existing = songs.find(
      (s) => s.title.toLowerCase() === entry.title.toLowerCase() &&
             (s.artist || '').toLowerCase() === (entry.artist || '').toLowerCase()
    );
    if (existing) {
      let changed = false;
      if (entry.tag && entry.tag !== existing.tag) { existing.tag = entry.tag; changed = true; }
      if (entry.keyNote && entry.keyNote !== existing.keyNote) { existing.keyNote = entry.keyNote; changed = true; }
      if (entry.bpm && entry.bpm !== existing.bpm) { existing.bpm = entry.bpm; changed = true; }
      if (entry.chordProgression && entry.chordProgression !== existing.chordProgression) { existing.chordProgression = entry.chordProgression; changed = true; }
      if (entry.lyrics && entry.lyrics !== existing.lyrics) { existing.lyrics = entry.lyrics; changed = true; }
      if (entry.externalTabUrl && entry.externalTabUrl !== existing.externalTabUrl) { existing.externalTabUrl = entry.externalTabUrl; changed = true; }
      if (changed) updated += 1;
      else skipped += 1;
    } else {
      songs.push(entry);
      added += 1;
    }
  }
  persistSongs();
  return { added, updated, skipped, total: songs.length };
}

function finishCurrentAndPromoteNext(explicitId) {
  // Capture #1 waiting BEFORE changing current playing status so the displayed #1 song
  // (accounting for the current singer's playing round offset) is always promoted next.
  const nextEntry = orderedWaitingItems()[0];
  const cur = explicitId
    ? findRequest(explicitId)
    : queue.find((r) => r.status === 'playing');
  if (cur && cur.status === 'playing') {
    cur.status = 'done';
    cur.finishedAt = Date.now();
  }
  if (nextEntry) {
    nextEntry.item.status = 'playing';
    nextEntry.item.pinned = false;
    nextEntry.item.startedAt = Date.now();
  }
  return hostNowPlaying();
}

function executeQueueAction(action, id) {
  if (action === 'finish_next') {
    finishCurrentAndPromoteNext(id);
    return true;
  }

  const item = findRequest(id);
  if (!item) return false;

  if (action === 'play') {
    queue.forEach((r) => {
      if (r.status === 'playing' && r.id !== item.id) {
        r.status = 'done';
        r.finishedAt = Date.now();
      }
    });
    item.status = 'playing';
    item.pinned = false;
    item.startedAt = Date.now();
    return true;
  }
  if (action === 'done') {
    item.status = 'done';
    item.finishedAt = Date.now();
    return true;
  }
  if (action === 'cancel') {
    item.status = 'cancelled';
    item.pinned = false;
    item.finishedAt = Date.now();
    return true;
  }
  if (action === 'skip') {
    item.status = 'skipped';
    item.pinned = false;
    item.finishedAt = Date.now();
    return true;
  }
  if (action === 'requeue') {
    const wasPlaying = item.status === 'playing';
    item.status = 'waiting';
    if (wasPlaying) {
      item.pinned = true;
      item.pinOrder = nextTopPinOrder();
    } else {
      item.pinned = false;
    }
    return true;
  }
  if (action === 'remove') {
    queue = queue.filter((r) => r.id !== id);
    return true;
  }
  if (action === 'top') {
    if (item.status !== 'waiting') return false;
    item.pinned = true;
    item.pinOrder = nextTopPinOrder();
    return true;
  }
  return false;
}

function hostAction(action, body) {
  const id = typeof body.id === 'string' ? body.id : '';

  if (action === 'accept' || action === 'pause') {
    accepting = action === 'accept';
    return true;
  }

  if (action === 'clearDone') {
    queue = queue.filter((r) => r.status === 'waiting' || r.status === 'playing');
    return true;
  }

  if (action === 'clearAll') {
    queue = [];
    return true;
  }

  if (action === 'addSong') {
    const title = clean(body.title, 60);
    if (!title) return false;
    songs.push(normalizeSong({ ...body, id: shortId('s'), title }));
    persistSongs();
    return true;
  }

  if (action === 'editSong') {
    const song = songs.find((s) => s.id === id);
    if (!song) return false;
    if (typeof body.title === 'string') {
      const title = clean(body.title, 60);
      if (!title) return false;
      song.title = title;
    }
    if (typeof body.artist === 'string') song.artist = clean(body.artist, 40);
    if (typeof body.tag === 'string') song.tag = clean(body.tag, 12);
    if (typeof body.keyNote === 'string') song.keyNote = clean(body.keyNote, 60);
    if (typeof body.bpm === 'string' || typeof body.bpm === 'number') song.bpm = clean(String(body.bpm), 12);
    if (typeof body.chordProgression === 'string') song.chordProgression = clean(body.chordProgression, 240);
    if (typeof body.lyrics === 'string') song.lyrics = cleanMultiline(body.lyrics, 40000);
    if (typeof body.externalTabUrl === 'string') song.externalTabUrl = cleanUrl(body.externalTabUrl);
    if (typeof body.enabled === 'boolean') song.enabled = body.enabled;
    persistSongs();
    return true;
  }

  if (action === 'toggleSong') {
    const song = songs.find((s) => s.id === id);
    if (!song) return false;
    song.enabled = typeof body.enabled === 'boolean' ? body.enabled : !song.enabled;
    persistSongs();
    return true;
  }

  if (action === 'removeSong') {
    const before = songs.length;
    songs = songs.filter((s) => s.id !== id);
    if (songs.length === before) return false;
    cleanupSongSheets(id);
    persistSongs();
    return true;
  }

  return executeQueueAction(action, id);
}

function cleanupSongSheets(songId) {
  if (!safeId(songId)) return;
  const dir = path.resolve(SHEETS_DIR, songId);
  if (!dir.startsWith(SHEETS_DIR + path.sep)) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {}
}

function streamFile(req, res, target, contentTypeOverride, extraHeaders = {}) {
  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const contentType = contentTypeOverride || MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    const range = req && req.headers && req.headers.range;
    if (range && typeof range === 'string' && range.startsWith('bytes=')) {
      const [startStr, endStr] = range.slice(6).split('-');
      const start = parseInt(startStr, 10);
      const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end < stat.size && start <= end) {
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          ...extraHeaders,
        });
        fs.createReadStream(target, { start, end }).pipe(res);
        return;
      }
    }
    const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    if (!range && req && req.headers && req.headers['if-none-match'] === etag && extraHeaders['Cache-Control'] === 'no-cache') {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      ETag: etag,
      'Cache-Control': extraHeaders['Cache-Control'] || 'no-cache',
      ...extraHeaders,
    });
    if (req && req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(target).pipe(res);
  });
}

const VERSIONED_ASSETS = new Set([
  '/tokens.css',
  '/style.css',
  '/theme.js',
  '/i18n.js',
  '/chordpro.js',
  '/app.js',
  '/host.js',
]);

function injectAssetVersions(html) {
  const v = encodeURIComponent(PKG_VERSION);
  return html.replace(
    /(href|src)="(\/(?:tokens\.css|style\.css|theme\.js|i18n\.js|chordpro\.js|app\.js|host\.js))"/g,
    `$1="$2?v=${v}"`
  );
}

function serveHtmlWithAssetVersions(req, res, target, extraHeaders = {}) {
  fs.readFile(target, 'utf8', (err, raw) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const html = injectAssetVersions(raw);
    const body = Buffer.from(html, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...extraHeaders,
    });
    res.end(req && req.method === 'HEAD' ? undefined : body);
  });
}

function serveStatic(req, res, url, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const extraHeaders = {};
  if (rel === '/host' || rel === '/admin') {
    rel = '/host.html';
    const magic = clean(url.searchParams.get('host') || '', 128);
    if (magic && timingSafeMatch(magic, hostKey)) {
      extraHeaders['Set-Cookie'] = makeSessionCookie(req, false);
    }
  }
  if (rel === '/tip.png') {
    const tip = refreshTipMeta();
    if (!tip.hasTip) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    streamFile(req, res, TIP_FILE, tip.mime);
    return;
  }
  const normalized = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const target = path.resolve(PUBLIC_DIR, '.' + path.sep + normalized.replace(/^[/\\]+/, ''));
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) {
    json(res, 403, { error: 'forbidden' });
    return;
  }
  if (rel === '/index.html' || rel === '/host.html') {
    serveHtmlWithAssetVersions(req, res, target, extraHeaders);
    return;
  }
  if (pathname.startsWith('/vendor/')) {
    extraHeaders['Cache-Control'] = 'public, max-age=86400';
  } else if (VERSIONED_ASSETS.has(pathname)) {
    extraHeaders['Cache-Control'] = url.searchParams.has('v')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
  }
  streamFile(req, res, target, null, extraHeaders);
}

function checkWishlistRate(clientKey) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const list = (wishlistRate.get(clientKey) || []).filter((ts) => now - ts < windowMs);
  if (list.length >= 12) return false;
  list.push(now);
  wishlistRate.set(clientKey, list);
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const method = req.method || 'GET';

  if (pathname === '/health' && (method === 'GET' || method === 'HEAD')) {
    const payload = {
      ok: true,
      service: 'song-request',
      version: PKG_VERSION,
      uptimeSec: uptimeSec(),
      clients: clients.size,
      accepting,
    };
    const body = JSON.stringify(payload);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(method === 'HEAD' ? undefined : body);
    return;
  }

  // ── Audience Identity Helper ──
  if (pathname === '/api/me' && method === 'GET') {
    const cid = extractClientId(req, url, null);
    json(res, 200, {
      ownerTag: ownerTagOf(cid),
      activeCount: activeCountForClient(cid),
      maxPerUser: settings.maxPerUser,
    });
    return;
  }

  // ── Session Auth Endpoints ──
  if (pathname === '/api/auth/me' && method === 'GET') {
    const st = authStatus(req, url);
    const extra = st.ok && st.via === 'key' ? { 'Set-Cookie': makeSessionCookie(req, false) } : {};
    json(res, 200, { authenticated: st.ok }, extra);
    return;
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (_) {
      json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
      return;
    }
    const candidate = clean(typeof body.password === 'string' ? body.password : (body.key || ''), 128);
    if (!timingSafeMatch(candidate, hostKey)) {
      json(res, 401, { code: 'invalid_key', error: '主持人密钥不正确' });
      return;
    }
    json(res, 200, { ok: true, authenticated: true }, { 'Set-Cookie': makeSessionCookie(req, false) });
    return;
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    json(res, 200, { ok: true, authenticated: false }, { 'Set-Cookie': makeSessionCookie(req, true) });
    return;
  }

  // ── SSE Stream ──
  if (pathname === '/api/events' && method === 'GET') {
    const hasHostParam = url.searchParams.has('host');
    let isHost = false;
    if (hasHostParam) {
      const st = authStatus(req, url);
      if (!st.ok) {
        json(res, st.code, { code: 'invalid_key', error: '主持人密钥不正确' });
        return;
      }
      isHost = true;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    res.write('retry: 2000\n\n');

    const client = {
      res,
      req,
      host: isHost,
      clientId: extractClientId(req, url, null),
    };
    clients.add(client);
    writeEvent(res, isHost ? hostState(req) : audienceState(client.clientId));
    if (!isHost) broadcastHosts();
    req.on('close', () => {
      clients.delete(client);
      broadcastHosts();
    });
    return;
  }

  // ── Public Audience Endpoints ──
  if (pathname === '/api/state' && method === 'GET') {
    json(res, 200, audienceState(extractClientId(req, url, null)));
    return;
  }

  if (pathname === '/api/request' && method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (_) {
      json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
      return;
    }
    if (!accepting) {
      json(res, 409, { code: 'paused', error: '现在暂停点歌，等开放后再试' });
      return;
    }
    const clientId = extractClientId(req, url, body);
    if (!clientId) {
      json(res, 400, { code: 'missing_client_id', error: '缺少客户端标识，请刷新重试' });
      return;
    }
    const song = songs.find((s) => s.id === body.songId && s.enabled !== false);
    if (!song) {
      json(res, 404, { code: 'song_not_found', error: '这首歌不在今日歌单中' });
      return;
    }
    const mine = queue.filter(
      (r) => r.clientId === clientId && (r.status === 'waiting' || r.status === 'playing')
    );
    if (mine.some((r) => r.songId === song.id)) {
      json(res, 409, { code: 'already_requested', error: `《${song.title}》已经点过了` });
      return;
    }
    const limit = settings.maxPerUser || DEFAULT_MAX_PER_USER;
    if (mine.length >= limit) {
      json(res, 409, { error: 'USER_QUEUE_LIMIT', code: 'USER_QUEUE_LIMIT', limit });
      return;
    }
    if (orderedWaitingItems().length >= MAX_WAITING) {
      json(res, 429, { code: 'queue_full', error: '队列已满，稍后再试' });
      return;
    }

    const nickname = clean(body.requester || body.nickname || '', 20) || '现场观众';
    const message = clean(body.note || body.message || '', 60);
    const item = {
      id: shortId('r'),
      songId: song.id,
      title: song.title,
      artist: song.artist,
      keyNote: song.keyNote || '',
      nickname,
      message,
      status: 'waiting',
      pinned: false,
      clientId,
      createdAt: Date.now(),
    };
    queue.push(item);
    persist();
    broadcast();
    json(res, 200, {
      ok: true,
      id: item.id,
      position: positionOf(item.id),
      ownerTag: ownerTagOf(clientId),
    });
    return;
  }

  // Audience self-cancel: DELETE /api/request/:id
  const reqDelMatch = pathname.match(/^\/api\/request\/([^/]+)$/);
  if (reqDelMatch && method === 'DELETE') {
    const reqId = decodeURIComponent(reqDelMatch[1]);
    const clientId = extractClientId(req, url, null);
    if (!clientId) {
      json(res, 403, { code: 'forbidden', error: '无权撤回此点歌' });
      return;
    }
    const item = findRequest(reqId);
    if (!item) {
      json(res, 404, { code: 'not_found', error: '点歌记录不存在' });
      return;
    }
    if (!timingSafeMatch(item.clientId || '', clientId)) {
      json(res, 403, { code: 'forbidden', error: '只能撤回自己点的歌' });
      return;
    }
    if (item.status !== 'waiting') {
      json(res, 409, { code: 'cannot_cancel_playing', error: '已开唱或已结束，无法撤回' });
      return;
    }
    queue = queue.filter((r) => r.id !== reqId);
    persist();
    broadcast();
    json(res, 200, { ok: true, id: reqId });
    return;
  }

  // ── Public & Host Custom Song Wishlist ──
  if (pathname === '/api/wishlist' && method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (_) {
      json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
      return;
    }
    const title = clean(body.title || '', 60);
    if (!title) {
      json(res, 400, { code: 'title_required', error: '歌名不能为空' });
      return;
    }
    const artist = clean(body.artist || '', 40);
    const requester = clean(body.requester || body.nickname || '', 20) || '现场观众';
    const note = clean(body.note || body.message || '', 80);
    const clientId = extractClientId(req, url, body) || String(req.socket.remoteAddress || 'anon');
    const voterTag = ownerTagOf(clientId);

    if (!checkWishlistRate(voterTag)) {
      json(res, 429, { code: 'rate_limited', error: '提交太频繁，稍后再试' });
      return;
    }

    const normKey = `${title.toLowerCase()}::${artist.toLowerCase()}`;
    const now = Date.now();
    let wish = wishlist.find((w) => `${w.title.toLowerCase()}::${(w.artist || '').toLowerCase()}` === normKey);
    let alreadyVoted = false;

    if (wish) {
      if (!Array.isArray(wish.voters)) wish.voters = [];
      if (wish.voters.includes(voterTag)) {
        alreadyVoted = true;
      } else {
        wish.voters.push(voterTag);
        wish.votes = (wish.votes || 0) + 1;
      }
      if (note || requester) {
        if (!Array.isArray(wish.notes)) wish.notes = [];
        wish.notes.unshift({ requester, note, at: now });
        wish.notes = wish.notes.slice(0, 10);
      }
      if (wish.status === 'dismissed') wish.status = 'pending';
      wish.updatedAt = now;
    } else {
      wish = {
        id: shortId('w'),
        title,
        artist,
        votes: 1,
        voters: [voterTag],
        notes: note || requester ? [{ requester, note, at: now }] : [],
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      wishlist.push(wish);
    }
    persistWishlist();
    broadcastHosts();
    json(res, 200, { ok: true, id: wish.id, votes: wish.votes, alreadyVoted });
    return;
  }

  if (pathname === '/api/wishlist' && method === 'GET') {
    if (!requireHost(req, res, url)) return;
    json(res, 200, { wishlist: sortedWishlist() });
    return;
  }

  const wishPromoteMatch = pathname.match(/^\/api\/wishlist\/([^/]+)\/promote$/);
  if (wishPromoteMatch && method === 'POST') {
    if (!requireHost(req, res, url)) return;
    const wishId = decodeURIComponent(wishPromoteMatch[1]);
    const wish = wishlist.find((w) => w.id === wishId);
    if (!wish) {
      json(res, 404, { code: 'not_found', error: '心愿记录不存在' });
      return;
    }
    let body = {};
    try { body = await readJsonBody(req); } catch (_) {}
    const existing = songs.find(
      (s) => s.title.toLowerCase() === wish.title.toLowerCase() &&
             (s.artist || '').toLowerCase() === (wish.artist || '').toLowerCase()
    );
    let song = existing;
    if (!song) {
      song = normalizeSong({
        id: shortId('s'),
        title: clean(body.title || wish.title, 60),
        artist: clean(body.artist !== undefined ? body.artist : wish.artist, 40),
        tag: clean(body.tag || '流行', 12) || '流行',
        keyNote: clean(body.keyNote || '', 60),
        enabled: body.enabled !== false,
      });
      songs.push(song);
      persistSongs();
    }
    wish.status = body.status === 'learned' ? 'learned' : 'learning';
    wish.updatedAt = Date.now();
    persistWishlist();
    broadcast();
    json(res, 200, { ok: true, song: hostSongSummary(song), wish });
    return;
  }

  const wishIdMatch = pathname.match(/^\/api\/wishlist\/([^/]+)$/);
  if (wishIdMatch && (method === 'PATCH' || method === 'DELETE')) {
    if (!requireHost(req, res, url)) return;
    const wishId = decodeURIComponent(wishIdMatch[1]);
    const wish = wishlist.find((w) => w.id === wishId);
    if (!wish) {
      json(res, 404, { code: 'not_found', error: '心愿记录不存在' });
      return;
    }
    if (method === 'DELETE') {
      wishlist = wishlist.filter((w) => w.id !== wishId);
      persistWishlist();
      broadcastHosts();
      json(res, 200, { ok: true });
      return;
    }
    let body;
    try { body = await readJsonBody(req); } catch (_) {
      json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
      return;
    }
    if (['pending', 'learning', 'learned', 'dismissed'].includes(body.status)) {
      wish.status = body.status;
      wish.updatedAt = Date.now();
      persistWishlist();
      broadcastHosts();
      json(res, 200, { ok: true, wish });
      return;
    }
    json(res, 400, { code: 'action_failed', error: '无效状态' });
    return;
  }

  // ── Host Queue Explicit Endpoints ──
  if (pathname === '/api/queue/finish-next' && method === 'POST') {
    if (!requireHost(req, res, url)) return;
    const np = finishCurrentAndPromoteNext();
    persist();
    broadcast();
    json(res, 200, { ok: true, nowPlaying: np });
    return;
  }

  const queueActionMatch = pathname.match(/^\/api\/queue\/([^/]+)\/action$/);
  if (queueActionMatch && method === 'POST') {
    if (!requireHost(req, res, url)) return;
    const reqId = decodeURIComponent(queueActionMatch[1]);
    let body;
    try {
      body = await readJsonBody(req);
    } catch (_) {
      json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
      return;
    }
    const action = typeof body.action === 'string' ? body.action : '';
    if (!executeQueueAction(action, reqId)) {
      json(res, 400, { code: 'action_failed', error: `操作失败：${action || '未知操作'}` });
      return;
    }
    persist();
    broadcast();
    json(res, 200, { ok: true, nowPlaying: hostNowPlaying() });
    return;
  }

  // ── QR Endpoint ──
  if (pathname === '/api/qr' && method === 'GET') {
    const isHostQr = url.searchParams.get('to') === 'host';
    if (isHostQr && !requireHost(req, res, url)) return;
    const target = isHostQr
      ? `${audienceUrl(req)}/host?host=${hostKey}`
      : audienceUrl(req);
    if (!qrcode) {
      json(res, 200, { url: target, dataUrl: null, error: 'qrcode module unavailable' });
      return;
    }
    try {
      const dataUrl = await qrcode.toDataURL(target, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 520,
        color: { dark: '#111111', light: '#ffffff' },
      });
      json(res, 200, { url: target, dataUrl });
    } catch (err) {
      json(res, 500, { url: target, dataUrl: null, error: err.message });
    }
    return;
  }

  // ── Private Guitar Sheets Endpoints (Host-Auth Only) ──
  const sheetServeMatch = pathname.match(/^\/api\/sheets\/([^/]+)\/([^/]+)$/);
  if (sheetServeMatch && (method === 'GET' || method === 'HEAD')) {
    if (!requireHost(req, res, url)) return;
    const songId = decodeURIComponent(sheetServeMatch[1]);
    const fileId = decodeURIComponent(sheetServeMatch[2]);
    if (!safeId(songId) || !safeId(fileId)) {
      json(res, 400, { code: 'invalid_path', error: '非法路径' });
      return;
    }
    const song = songs.find((s) => s.id === songId);
    const meta = song && Array.isArray(song.sheets) ? song.sheets.find((sh) => sh.id === fileId) : null;
    if (!meta) {
      json(res, 404, { code: 'not_found', error: '谱面文件不存在' });
      return;
    }
    const filePath = path.resolve(SHEETS_DIR, songId, fileId + meta.ext);
    if (!filePath.startsWith(SHEETS_DIR + path.sep)) {
      json(res, 403, { error: 'forbidden' });
      return;
    }
    streamFile(req, res, filePath, meta.mime, {
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    });
    return;
  }

  const sheetDelMatch = pathname.match(/^\/api\/songs\/([^/]+)\/sheets\/([^/]+)$/);
  if (sheetDelMatch && method === 'DELETE') {
    if (!requireHost(req, res, url)) return;
    const songId = decodeURIComponent(sheetDelMatch[1]);
    const fileId = decodeURIComponent(sheetDelMatch[2]);
    const song = songs.find((s) => s.id === songId);
    if (!song || !Array.isArray(song.sheets)) {
      json(res, 404, { code: 'not_found', error: '曲目不存在' });
      return;
    }
    const meta = song.sheets.find((sh) => sh.id === fileId);
    if (!meta) {
      json(res, 404, { code: 'not_found', error: '谱面文件不存在' });
      return;
    }
    song.sheets = song.sheets.filter((sh) => sh.id !== fileId);
    if (safeId(songId) && safeId(fileId)) {
      const target = path.resolve(SHEETS_DIR, songId, fileId + meta.ext);
      if (target.startsWith(SHEETS_DIR + path.sep)) {
        try { if (fs.existsSync(target)) fs.unlinkSync(target); } catch (_) {}
      }
    }
    persistSongs();
    broadcastHosts();
    json(res, 200, { ok: true, sheets: song.sheets });
    return;
  }

  const sheetUpMatch = pathname.match(/^\/api\/songs\/([^/]+)\/sheets$/);
  if (sheetUpMatch && method === 'POST') {
    if (!requireHost(req, res, url)) return;
    const songId = decodeURIComponent(sheetUpMatch[1]);
    const song = songs.find((s) => s.id === songId);
    if (!song || !safeId(songId)) {
      json(res, 404, { code: 'song_not_found', error: '曲目不存在' });
      return;
    }
    let buf;
    try {
      buf = await readRawBody(req, SHEET_MAX_BYTES);
    } catch (err) {
      if (err && err.code === 'TOO_LARGE') {
        json(res, 413, { code: 'sheet_too_large', error: '文件超过 15MB 限制' });
        return;
      }
      json(res, 400, { code: 'invalid_upload', error: '上传失败' });
      return;
    }
    const detected = detectSheetType(buf);
    if (!detected) {
      json(res, 400, { code: 'sheet_invalid_format', error: '仅支持 PDF / PNG / JPEG / WebP 吉他谱文件' });
      return;
    }
    let rawName = String(req.headers['x-file-name'] || '');
    try { rawName = decodeURIComponent(rawName); } catch (_) {}
    const displayName = clean(path.basename(rawName || '') || ('sheet' + detected.ext), 120);
    const fileId = 'sh_' + crypto.randomBytes(6).toString('hex');
    const targetDir = path.resolve(SHEETS_DIR, songId);
    const targetFile = path.resolve(targetDir, fileId + detected.ext);
    if (!targetFile.startsWith(SHEETS_DIR + path.sep)) {
      json(res, 403, { error: 'forbidden' });
      return;
    }
    try {
      writeAtomicSync(targetFile, buf);
    } catch (err) {
      json(res, 500, { code: 'sheet_save_failed', error: err.message });
      return;
    }
    const sheetMeta = {
      id: fileId,
      name: displayName,
      mime: detected.mime,
      ext: detected.ext,
      size: buf.length,
      uploadedAt: new Date().toISOString(),
    };
    if (!Array.isArray(song.sheets)) song.sheets = [];
    song.sheets.push(sheetMeta);
    persistSongs();
    broadcastHosts();
    json(res, 201, { ok: true, sheet: sheetMeta, sheets: song.sheets });
    return;
  }

  // ── Operator Song CRUD & Batch Import Endpoints ──
  if (pathname === '/api/songs' && method === 'GET') {
    if (!requireHost(req, res, url)) return;
    json(res, 200, { songs: songs.map(hostSongSummary) });
    return;
  }

  if (pathname === '/api/songs' && method === 'POST') {
    if (!requireHost(req, res, url)) return;
    let body;
    try {
      body = await readJsonBody(req);
    } catch (_) {
      json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
      return;
    }
    const title = clean(body.title, 60);
    if (!title) {
      json(res, 400, { code: 'title_required', error: '歌名不能为空' });
      return;
    }
    const song = normalizeSong({ ...body, id: shortId('s'), title });
    songs.push(song);
    persistSongs();
    broadcast();
    json(res, 201, { ok: true, song: hostSongDetail(song) });
    return;
  }

  if (pathname === '/api/songs/import' && method === 'POST') {
    if (!requireHost(req, res, url)) return;
    let body;
    try {
      body = await readJsonBody(req, BODY_LIMIT);
    } catch (_) {
      json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
      return;
    }
    const mode = body.mode === 'replace' ? 'replace' : 'merge';
    let entries = [];
    if (Array.isArray(body.songs)) {
      entries = body.songs;
    } else if (typeof body.text === 'string') {
      entries = parseBatchLines(body.text);
    }
    if (!entries.length) {
      json(res, 400, { code: 'import_empty', error: '未解析到有效曲目' });
      return;
    }
    const result = importSongs(entries, mode);
    broadcast();
    json(res, 200, { ok: true, ...result });
    return;
  }

  const songIdMatch = pathname.match(/^\/api\/songs\/([^/]+)$/);
  if (songIdMatch && (method === 'GET' || method === 'PATCH' || method === 'PUT' || method === 'DELETE')) {
    if (!requireHost(req, res, url)) return;
    const songId = decodeURIComponent(songIdMatch[1]);
    const song = songs.find((s) => s.id === songId);
    if (!song) {
      json(res, 404, { code: 'song_not_found', error: '曲目不存在' });
      return;
    }
    if (method === 'GET') {
      json(res, 200, { song: hostSongDetail(song) });
      return;
    }
    if (method === 'DELETE') {
      songs = songs.filter((s) => s.id !== songId);
      cleanupSongSheets(songId);
      persistSongs();
      broadcast();
      json(res, 200, { ok: true });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (_) {
      json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
      return;
    }
    if (typeof body.title === 'string') {
      const title = clean(body.title, 60);
      if (!title) {
        json(res, 400, { code: 'title_required', error: '歌名不能为空' });
        return;
      }
      song.title = title;
    }
    if (typeof body.artist === 'string') song.artist = clean(body.artist, 40);
    if (typeof body.tag === 'string') song.tag = clean(body.tag, 12);
    if (typeof body.keyNote === 'string') song.keyNote = clean(body.keyNote, 60);
    if (typeof body.bpm === 'string' || typeof body.bpm === 'number') song.bpm = clean(String(body.bpm), 12);
    if (typeof body.chordProgression === 'string') song.chordProgression = clean(body.chordProgression, 240);
    if (typeof body.lyrics === 'string') song.lyrics = cleanMultiline(body.lyrics, 40000);
    if (typeof body.externalTabUrl === 'string') song.externalTabUrl = cleanUrl(body.externalTabUrl);
    if (typeof body.enabled === 'boolean') song.enabled = body.enabled;
    persistSongs();
    broadcast();
    json(res, 200, { ok: true, song: hostSongDetail(song) });
    return;
  }

  // ── Stage Settings Endpoints ──
  if (pathname === '/api/settings' && method === 'GET') {
    if (!requireHost(req, res, url)) return;
    json(res, 200, { ...publicSettings(), accepting });
    return;
  }

  if (pathname === '/api/settings' && (method === 'PUT' || method === 'PATCH' || method === 'POST')) {
    if (!requireHost(req, res, url)) return;
    let body;
    try {
      body = await readJsonBody(req);
    } catch (_) {
      json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
      return;
    }
    if (typeof body.stageName === 'string') settings.stageName = clean(body.stageName, 40);
    if (typeof body.tipPrompt === 'string') settings.tipPrompt = clean(body.tipPrompt, 80);
    const nextMax = body.maxPerUser !== undefined ? body.maxPerUser : body.maxPending;
    if (nextMax !== undefined) settings.maxPerUser = clampInt(nextMax, 1, 10, settings.maxPerUser);
    if (typeof body.fairQueue === 'boolean') settings.fairQueue = body.fairQueue;
    if (body.defaultTheme === 'dark' || body.defaultTheme === 'light' || body.defaultTheme === 'system') {
      settings.defaultTheme = body.defaultTheme;
    }
    if (typeof body.accepting === 'boolean') {
      accepting = body.accepting;
      persist();
    }
    persistSettings();
    broadcast();
    json(res, 200, { ok: true, settings: { ...publicSettings(), accepting } });
    return;
  }

  // ── Operator Live Test Request Endpoint ──
  if (pathname === '/api/test-request' && method === 'POST') {
    if (!requireHost(req, res, url)) return;
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch (_) {
      body = {};
    }
    const targetSong = (body.songId && songs.find((s) => s.id === body.songId)) ||
      songs.find((s) => s.enabled !== false) ||
      songs[0];
    if (!targetSong) {
      json(res, 400, { code: 'song_not_found', error: '歌单为空' });
      return;
    }
    const item = {
      id: shortId('r'),
      songId: targetSong.id,
      title: targetSong.title,
      artist: targetSong.artist,
      keyNote: targetSong.keyNote || '',
      nickname: clean(body.nickname || '', 20) || '现场测试',
      message: clean(body.message || '', 60) || '模拟点歌测试',
      status: 'waiting',
      pinned: false,
      clientId: 'host_sim_' + shortId('t'),
      createdAt: Date.now(),
    };
    queue.push(item);
    persist();
    broadcast();
    json(res, 200, { ok: true, id: item.id, title: item.title, position: positionOf(item.id) });
    return;
  }

  // ── Tip QR Upload / Delete ──
  if (pathname === '/api/tip' && method === 'POST') {
    if (!requireHost(req, res, url)) return;
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    let imgBuf = null;
    try {
      if (contentType.includes('application/json')) {
        const body = await readJsonBody(req, TIP_JSON_LIMIT);
        const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl.trim() : '';
        const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!match) {
          json(res, 400, { code: 'tip_invalid_format', error: '仅支持 PNG / JPEG / WebP 图片' });
          return;
        }
        imgBuf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
      } else {
        imgBuf = await readRawBody(req, TIP_MAX_BYTES);
      }
    } catch (err) {
      if (err && err.code === 'TOO_LARGE') {
        json(res, 413, { code: 'tip_too_large', error: '图片超过 2MB 限制' });
        return;
      }
      json(res, 400, { code: 'invalid_json', error: '上传格式不正确' });
      return;
    }

    if (!imgBuf || imgBuf.length === 0) {
      json(res, 400, { code: 'tip_invalid_format', error: '未收到图片内容' });
      return;
    }
    if (imgBuf.length > TIP_MAX_BYTES) {
      json(res, 413, { code: 'tip_too_large', error: '图片超过 2MB 限制' });
      return;
    }
    const mime = detectImageMime(imgBuf);
    if (!mime) {
      json(res, 400, { code: 'tip_invalid_format', error: '仅支持 PNG / JPEG / WebP 图片' });
      return;
    }

    try {
      writeAtomicSync(TIP_FILE, imgBuf);
    } catch (err) {
      json(res, 500, { code: 'tip_save_failed', error: err.message });
      return;
    }
    const meta = refreshTipMeta();
    broadcast();
    json(res, 200, { ok: true, hasTip: true, mime: meta.mime, size: meta.size, updatedAt: meta.updatedAt });
    return;
  }

  if (pathname === '/api/tip' && method === 'DELETE') {
    if (!requireHost(req, res, url)) return;
    try {
      if (fs.existsSync(TIP_FILE)) fs.unlinkSync(TIP_FILE);
    } catch (err) {
      json(res, 500, { code: 'tip_delete_failed', error: err.message });
      return;
    }
    refreshTipMeta();
    broadcast();
    json(res, 200, { ok: true, hasTip: false });
    return;
  }

  // ── Host State & Action Endpoint ──
  if (pathname === '/api/host' && method === 'GET') {
    if (!requireHost(req, res, url)) return;
    json(res, 200, hostState(req));
    return;
  }

  if (pathname === '/api/host' && method === 'POST') {
    if (!requireHost(req, res, url)) return;
    let body;
    try {
      body = await readJsonBody(req);
    } catch (_) {
      json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
      return;
    }
    const action = typeof body.action === 'string' ? body.action : '';
    if (!hostAction(action, body)) {
      json(res, 400, { code: 'action_failed', error: `操作失败：${action || '未知操作'}` });
      return;
    }
    persist();
    broadcast();
    json(res, 200, { ok: true });
    return;
  }

  if (pathname.startsWith('/api/')) {
    json(res, 404, { error: 'no such endpoint' });
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    json(res, 405, { error: 'method not allowed' });
    return;
  }
  serveStatic(req, res, url, pathname);
});

const heartbeat = setInterval(() => {
  for (const c of clients) {
    try { c.res.write(': ping\n\n'); } catch (_) {}
  }
}, 25000);
heartbeat.unref();

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received, persisting state...`);
  clearInterval(heartbeat);
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    writeAtomicSync(QUEUE_FILE, queuePayload());
    writeAtomicSync(SETTINGS_FILE, JSON.stringify(settings, null, 2) + '\n');
    writeAtomicSync(WISHLIST_FILE, JSON.stringify(wishlist, null, 2) + '\n');
  } catch (err) {
    console.error('Failed to persist state before exit:', err.message);
  }
  for (const c of clients) {
    try { c.res.end(); } catch (_) {}
  }
  clients.clear();
  const forceExit = setTimeout(() => process.exit(0), 2000);
  forceExit.unref();
  server.close(() => process.exit(0));
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

load();
persist();

server.listen(PORT, BIND, () => {
  const ips = lanAddresses();
  const lines = [];
  lines.push('');
  lines.push(`  song-request v${PKG_VERSION} ready`);
  lines.push('');
  if (PUBLIC_URL) {
    lines.push(`  Audience  ${PUBLIC_URL}`);
  } else {
    lines.push('  Audience (LAN):');
    if (ips.length === 0) lines.push('    http://localhost:' + PORT);
    for (const ip of ips) lines.push(`    http://${ip}:${PORT}`);
  }
  const hostBase = PUBLIC_URL || (ips[0] ? `http://${ips[0]}:${PORT}` : `http://localhost:${PORT}`);
  lines.push('');
  if (ENV_HOST_KEY) {
    lines.push(`  Host Console  ${hostBase}/host (HOST_KEY from env)`);
  } else {
    lines.push(`  Host Console  ${hostBase}/host?host=${hostKey}`);
    lines.push(`  Host Key      ${hostKey}`);
  }
  const enabledCount = songs.filter((s) => s.enabled !== false).length;
  lines.push('');
  lines.push(`  Songs ${enabledCount}/${songs.length} · Queue ${queue.length} · Wishes ${wishlist.length} · Accepting ${accepting ? 'on' : 'off'} · Tip QR ${tipMeta.hasTip ? 'set' : 'none'}`);
  if (!qrcode) lines.push('  Note: qrcode module unavailable; run npm install');
  lines.push('');
  console.log(lines.join('\n'));
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Retry with PORT=3001 node server.js`);
  } else {
    console.error('Server startup failed:', err.message);
  }
  process.exit(1);
});
