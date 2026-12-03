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
const TIP_FILE = path.join(DATA_DIR, 'tip.png');

const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '1.2.0';
  } catch (_) {
    return '1.2.0';
  }
})();

const PORT = Number(process.env.PORT) || 3000;
const BIND = process.env.BIND || '0.0.0.0';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const ENV_HOST_KEY = clean(process.env.HOST_KEY || '', 128);
const DEFAULT_MAX_PENDING = clampInt(process.env.MAX_PENDING, 1, 10, 2);
const MAX_WAITING = clampInt(process.env.MAX_WAITING, 5, 500, 60);
const BODY_LIMIT = 256 * 1024;
const TIP_MAX_BYTES = 2 * 1024 * 1024;
const TIP_JSON_LIMIT = Math.ceil(TIP_MAX_BYTES * 1.45) + 4096;
const SESSION_COOKIE = 'sr_session';
const SESSION_TTL_SEC = 30 * 24 * 60 * 60;
const STARTED_AT = Date.now();

let qrcode = null;
try { qrcode = require('qrcode'); } catch (_) { qrcode = null; }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

let songs = [];
let queue = [];
let accepting = true;
let hostKey = '';
let settings = {
  stageName: '',
  tipPrompt: '',
  maxPending: DEFAULT_MAX_PENDING,
  defaultTheme: 'dark',
};
let tipMeta = { hasTip: false, updatedAt: null, mime: 'image/png', size: 0 };

const clients = new Set();

function shortId(prefix) {
  return prefix + crypto.randomBytes(5).toString('hex');
}

function clean(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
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
  // Ignore `?host=1` sentinel used for cookie-authenticated SSE connections
  const magicHost = qHost && qHost !== '1' ? qHost : '';
  return hKey || qKey || magicHost;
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

function normalizeSong(s) {
  return {
    id: typeof s.id === 'string' && s.id ? clean(s.id, 32) : shortId('s'),
    title: clean(s.title, 60),
    artist: clean(s.artist || '', 40),
    tag: clean(s.tag || '', 12),
    keyNote: clean(s.keyNote || '', 60),
    enabled: s.enabled !== false,
  };
}

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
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
  } else {
    hostKey = ENV_HOST_KEY || shortId('k');
  }

  const savedSettings = readJson(SETTINGS_FILE, null);
  if (savedSettings && typeof savedSettings === 'object') {
    const dt = savedSettings.defaultTheme;
    settings = {
      stageName: clean(savedSettings.stageName || '', 40),
      tipPrompt: clean(savedSettings.tipPrompt || '', 80),
      maxPending: clampInt(savedSettings.maxPending, 1, 10, DEFAULT_MAX_PENDING),
      defaultTheme: dt === 'light' || dt === 'system' || dt === 'dark' ? dt : 'dark',
    };
  }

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
    songs.map(({ title, artist, tag, keyNote, enabled }) => ({ title, artist, tag, keyNote, enabled })),
    null,
    2
  ) + '\n';
  writeAtomicAsync(SONGS_FILE, payload, 'songs.json');
}

function persistSettings() {
  const payload = JSON.stringify(settings, null, 2) + '\n';
  writeAtomicAsync(SETTINGS_FILE, payload, 'settings.json');
}

function waitingItems() {
  return queue.filter((r) => r.status === 'waiting');
}

function positionOf(id) {
  const waiting = waitingItems();
  const idx = waiting.findIndex((r) => r.id === id);
  return idx === -1 ? null : idx + 1;
}

function resolveKeyNote(item) {
  if (item.songId) {
    const liveSong = songs.find((s) => s.id === item.songId);
    if (liveSong) return liveSong.keyNote || '';
  }
  return item.keyNote || '';
}

function nowPlaying(includeKeyNote = false) {
  const item = queue.find((r) => r.status === 'playing');
  if (!item) return null;
  const base = { id: item.id, title: item.title, artist: item.artist, nickname: item.nickname };
  if (includeKeyNote) base.keyNote = resolveKeyNote(item);
  return base;
}

// Public audience list: ONLY enabled songs, NEVER includes keyNote or enabled flag
function audienceSongOptions() {
  return songs
    .filter((s) => s.enabled !== false)
    .map((s) => ({ id: s.id, title: s.title, artist: s.artist, tag: s.tag }));
}

// Operator list: ALL songs including host-only keyNote and enabled flag
function hostSongOptions() {
  return songs.map((s) => ({
    id: s.id,
    title: s.title,
    artist: s.artist,
    tag: s.tag,
    keyNote: s.keyNote || '',
    enabled: s.enabled !== false,
  }));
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

function audienceState(clientId) {
  const mine = queue
    .filter((r) => r.clientId === clientId && (r.status === 'waiting' || r.status === 'playing'))
    .map((r) => ({
      id: r.id,
      songId: r.songId,
      title: r.title,
      artist: r.artist,
      status: r.status,
      position: positionOf(r.id),
    }));
  const tip = refreshTipMeta();
  return {
    type: 'state',
    accepting,
    nowPlaying: nowPlaying(false),
    waitingCount: waitingItems().length,
    songs: audienceSongOptions(),
    mine,
    hasTip: tip.hasTip,
    tipUpdatedAt: tip.updatedAt,
    settings: {
      stageName: settings.stageName,
      tipPrompt: settings.tipPrompt,
      maxPending: settings.maxPending,
      defaultTheme: settings.defaultTheme,
    },
  };
}

function hostState(req) {
  const counts = clientCounts();
  const tip = refreshTipMeta();
  const enabledCount = songs.filter((s) => s.enabled !== false).length;
  return {
    type: 'state',
    accepting,
    nowPlaying: nowPlaying(true),
    songs: hostSongOptions(),
    queue: queue.map((r) => ({
      id: r.id,
      songId: r.songId,
      title: r.title,
      artist: r.artist,
      keyNote: resolveKeyNote(r),
      nickname: r.nickname,
      message: r.message,
      status: r.status,
      createdAt: r.createdAt,
      position: positionOf(r.id),
    })),
    settings: {
      stageName: settings.stageName,
      tipPrompt: settings.tipPrompt,
      maxPending: settings.maxPending,
      defaultTheme: settings.defaultTheme,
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
      waitingCount: waitingItems().length,
      hasTip: tip.hasTip,
      tipUpdatedAt: tip.updatedAt,
      publicUrl: PUBLIC_URL || (req ? audienceUrl(req) : ''),
    },
  };
}

function writeEvent(res, obj) {
  try {
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
  } catch (_) {
    /* connection closed */
  }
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

function firstWaitingIndex() {
  return queue.findIndex((r) => r.status === 'waiting');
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
    .map((s) => ({
      title: clean(s.title, 60),
      artist: clean(s.artist || '', 40),
      tag: clean(s.tag || '流行', 12) || '流行',
      keyNote: clean(s.keyNote || '', 60),
      enabled: s.enabled !== false,
    }));

  if (mode === 'replace') {
    const seen = new Set();
    const next = [];
    for (const entry of normalized) {
      const k = `${entry.title.toLowerCase()}::${entry.artist.toLowerCase()}`;
      if (seen.has(k)) continue;
      seen.add(k);
      next.push({ id: shortId('s'), ...entry });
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
      if (changed) updated += 1;
      else skipped += 1;
    } else {
      songs.push({ id: shortId('s'), ...entry });
      added += 1;
    }
  }
  persistSongs();
  return { added, updated, skipped, total: songs.length };
}

function hostAction(action, body) {
  const id = typeof body.id === 'string' ? body.id : '';

  if (action === 'accept' || action === 'pause') {
    accepting = action === 'accept';
    return true;
  }

  if (action === 'clearDone') {
    queue = queue.filter((r) => r.status !== 'done' && r.status !== 'skipped');
    return true;
  }

  if (action === 'clearAll') {
    queue = [];
    return true;
  }

  if (action === 'addSong') {
    const title = clean(body.title, 60);
    if (!title) return false;
    songs.push({
      id: shortId('s'),
      title,
      artist: clean(body.artist || '', 40),
      tag: clean(body.tag || '', 12),
      keyNote: clean(body.keyNote || '', 60),
      enabled: body.enabled !== false,
    });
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
    persistSongs();
    return true;
  }

  const item = findRequest(id);
  if (!item) return false;

  if (action === 'play') {
    queue.forEach((r) => { if (r.status === 'playing') r.status = 'waiting'; });
    item.status = 'playing';
    const idx = queue.indexOf(item);
    queue.splice(idx, 1);
    queue.unshift(item);
    return true;
  }
  if (action === 'done') { item.status = 'done'; return true; }
  if (action === 'skip') { item.status = 'skipped'; return true; }
  if (action === 'requeue') { item.status = 'waiting'; return true; }
  if (action === 'remove') {
    queue = queue.filter((r) => r.id !== id);
    return true;
  }
  if (action === 'top') {
    if (item.status !== 'waiting') return false;
    queue = queue.filter((r) => r.id !== id);
    const at = firstWaitingIndex();
    queue.splice(at === -1 ? queue.length : at, 0, item);
    return true;
  }
  return false;
}

function streamFile(res, target, contentTypeOverride, extraHeaders = {}) {
  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentTypeOverride || MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      ...extraHeaders,
    });
    fs.createReadStream(target).pipe(res);
  });
}

function serveStatic(req, res, url, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const extraHeaders = {};
  if (rel === '/host' || rel === '/admin') {
    rel = '/host.html';
    // Magic link ?host=<HOST_KEY>: set HttpOnly cookie directly on initial page load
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
    streamFile(res, TIP_FILE, tip.mime);
    return;
  }
  const target = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!target.startsWith(PUBLIC_DIR)) {
    json(res, 403, { error: 'forbidden' });
    return;
  }
  streamFile(res, target, null, extraHeaders);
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
      clientId: clean(url.searchParams.get('clientId'), 64),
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
    json(res, 200, audienceState(clean(url.searchParams.get('clientId'), 64)));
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
    const clientId = clean(body.clientId, 64);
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
    const maxPending = settings.maxPending || DEFAULT_MAX_PENDING;
    if (mine.length >= maxPending) {
      json(res, 429, { code: 'max_pending', maxPending, error: `每人最多同时排 ${maxPending} 首` });
      return;
    }
    if (waitingItems().length >= MAX_WAITING) {
      json(res, 429, { code: 'queue_full', error: '队列已满，稍后再试' });
      return;
    }

    const nickname = clean(body.nickname, 20) || '匿名朋友';
    const message = clean(body.message, 60);
    const item = {
      id: shortId('r'),
      songId: song.id,
      title: song.title,
      artist: song.artist,
      keyNote: song.keyNote || '',
      nickname,
      message,
      status: 'waiting',
      clientId,
      createdAt: Date.now(),
    };
    queue.push(item);
    persist();
    broadcast();
    json(res, 200, { ok: true, id: item.id, position: positionOf(item.id) });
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

  // ── Operator Song CRUD & Batch Import Endpoints ──
  if (pathname === '/api/songs' && method === 'GET') {
    if (!requireHost(req, res, url)) return;
    json(res, 200, { songs: hostSongOptions() });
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
    const song = {
      id: shortId('s'),
      title,
      artist: clean(body.artist || '', 40),
      tag: clean(body.tag || '', 12),
      keyNote: clean(body.keyNote || '', 60),
      enabled: body.enabled !== false,
    };
    songs.push(song);
    persistSongs();
    broadcast();
    json(res, 201, { ok: true, song });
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
  if (songIdMatch && (method === 'PATCH' || method === 'PUT' || method === 'DELETE')) {
    if (!requireHost(req, res, url)) return;
    const songId = decodeURIComponent(songIdMatch[1]);
    if (method === 'DELETE') {
      const before = songs.length;
      songs = songs.filter((s) => s.id !== songId);
      if (songs.length === before) {
        json(res, 404, { code: 'song_not_found', error: '曲目不存在' });
        return;
      }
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
    const song = songs.find((s) => s.id === songId);
    if (!song) {
      json(res, 404, { code: 'song_not_found', error: '曲目不存在' });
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
    if (typeof body.enabled === 'boolean') song.enabled = body.enabled;
    persistSongs();
    broadcast();
    json(res, 200, { ok: true, song });
    return;
  }

  // ── Stage Settings Endpoints ──
  if (pathname === '/api/settings' && method === 'GET') {
    if (!requireHost(req, res, url)) return;
    json(res, 200, { ...settings, accepting });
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
    if (body.maxPending !== undefined) settings.maxPending = clampInt(body.maxPending, 1, 10, settings.maxPending);
    if (body.defaultTheme === 'dark' || body.defaultTheme === 'light' || body.defaultTheme === 'system') {
      settings.defaultTheme = body.defaultTheme;
    }
    if (typeof body.accepting === 'boolean') {
      accepting = body.accepting;
      persist();
    }
    persistSettings();
    broadcast();
    json(res, 200, { ok: true, settings: { ...settings, accepting } });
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
    try { c.res.write(': ping\n\n'); } catch (_) { /* ignore */ }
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
  } catch (err) {
    console.error('Failed to persist state before exit:', err.message);
  }
  for (const c of clients) {
    try { c.res.end(); } catch (_) { /* ignore */ }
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
  lines.push(`  Songs ${enabledCount}/${songs.length} · Queue ${queue.length} · Accepting ${accepting ? 'on' : 'off'} · Tip QR ${tipMeta.hasTip ? 'set' : 'none'}`);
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
