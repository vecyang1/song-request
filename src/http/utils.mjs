import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MIME_TYPES, VERSIONED_ASSETS } from '../config.mjs';
import { clean } from '../core/sanitize.mjs';

const AUTOMATION_UA_RE = /(uptime-kuma|headlesschrome|playwright|puppeteer|curl\/|node-fetch|ego-browser|python-requests|python-httpx|wget\/|go-http-client|bot\b|spider\b|crawler\b)/i;
const SCANNER_UA_RE = /(slackbot|googleimageproxy|outlook-ios-linkpreview|safelinks|barracuda|mimecast|wechat-linkpreview|facebookexternalhit|twitterbot|discordbot|whatsapp|telegrambot)/i;

const ATTR_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'gclid',
  'gbraid',
  'wbraid',
  'fbclid',
  'msclkid',
  'ttclid',
];

export function json(res, code, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

export function text(res, code, bodyText, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  const body = Buffer.from(String(bodyText ?? ''), 'utf8');
  res.writeHead(code, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    ...extraHeaders,
  });
  res.end(body);
}

export function redirect(res, location, code = 302, extraHeaders = {}) {
  res.writeHead(code, {
    Location: location,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end();
}

export function readRawBody(req, limit = 512 * 1024) {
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

export async function readJsonBody(req, limit = 512 * 1024) {
  const buf = await readRawBody(req, limit);
  if (!buf.length) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    const err = new Error('invalid json');
    err.code = 'INVALID_JSON';
    throw err;
  }
}

export function parseCookies(req) {
  const raw = req?.headers?.cookie;
  const map = {};
  if (!raw || typeof raw !== 'string') return map;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try { map[k] = decodeURIComponent(v); } catch { map[k] = v; }
    }
  }
  return map;
}

export function isSecureRequest(req, config) {
  if (req?.socket?.encrypted) return true;
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  if (config?.publicUrl && config.publicUrl.startsWith('https://')) {
    const host = String(req?.headers?.host || '').toLowerCase();
    if (host && !host.startsWith('127.0.0.1') && !host.startsWith('localhost')) return true;
  }
  return false;
}

export function serializeCookie(name, value, {
  path: cookiePath = '/',
  maxAge = undefined,
  httpOnly = true,
  sameSite = 'Lax',
  secure = false,
} = {}) {
  const parts = [`${name}=${encodeURIComponent(String(value ?? ''))}`, `Path=${cookiePath}`];
  if (httpOnly) parts.push('HttpOnly');
  if (sameSite) parts.push(`SameSite=${sameSite}`);
  if (typeof maxAge === 'number') parts.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function appendSetCookie(headers, cookieStr) {
  if (!cookieStr) return headers;
  const existing = headers['Set-Cookie'];
  if (!existing) {
    headers['Set-Cookie'] = cookieStr;
  } else if (Array.isArray(existing)) {
    existing.push(cookieStr);
  } else {
    headers['Set-Cookie'] = [existing, cookieStr];
  }
  return headers;
}

export function audienceOrigin(req, config) {
  if (config?.publicUrl) return config.publicUrl;
  const proto = String(req?.headers?.['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = req?.headers?.host || `localhost:${config?.port || 3000}`;
  return `${proto}://${host}`;
}

export function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const info of ifaces[name] || []) {
      if (info.family === 'IPv4' && !info.internal) out.push(info.address);
    }
  }
  return out;
}

export function clientIp(req) {
  const cfIp = clean(String(req?.headers?.['cf-connecting-ip'] || ''), 64);
  if (cfIp) return cfIp;
  const xff = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  if (xff) return clean(xff, 64);
  const realIp = clean(String(req?.headers?.['x-real-ip'] || ''), 64);
  if (realIp) return realIp;
  return clean(String(req?.socket?.remoteAddress || '127.0.0.1'), 64);
}

export function ipSubnetPrefix(ip) {
  const raw = String(ip || '');
  if (raw.includes(':')) {
    return raw.split(':').slice(0, 4).join(':');
  }
  return raw.split('.').slice(0, 3).join('.');
}

export function extractClientId(req, url, body) {
  return (
    clean(String(req?.headers?.['x-client-id'] || ''), 64) ||
    clean(String(body?.clientId || ''), 64) ||
    clean(String(url?.searchParams?.get('clientId') || ''), 64)
  );
}

export function streamFile(req, res, target, contentTypeOverride = null, extraHeaders = {}) {
  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const contentType = contentTypeOverride || MIME_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream';
    const range = req?.headers?.range;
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
    const cacheCtrl = extraHeaders['Cache-Control'] || 'no-cache';
    if (!range && req?.headers?.['if-none-match'] === etag && cacheCtrl === 'no-cache') {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      ETag: etag,
      'Cache-Control': cacheCtrl,
      ...extraHeaders,
    });
    if (req && req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(target).pipe(res);
  });
}

function escapeHtmlAttr(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const ASSET_PATH_PATTERN = Array.from(VERSIONED_ASSETS)
  .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
const ASSET_INJECT_RE = new RegExp(`(href|src)="(${ASSET_PATH_PATTERN})"`, 'g');

export function injectHtmlTokens(rawHtml, {
  version = '3.0.0',
  roomSlug = '',
  roomBaseMode = '',
  analyticsMeta = null,
  extraMeta = {},
} = {}) {
  const v = encodeURIComponent(version);
  let html = String(rawHtml || '').replace(ASSET_INJECT_RE, `$1="$2?v=${v}"`);

  const metas = [];
  if (roomSlug) {
    metas.push(`<meta name="sr-room-slug" content="${escapeHtmlAttr(roomSlug)}">`);
  }
  if (roomBaseMode) {
    metas.push(`<meta name="sr-room-mode" content="${escapeHtmlAttr(roomBaseMode)}">`);
  }
  if (analyticsMeta && typeof analyticsMeta === 'object') {
    metas.push(`<meta name="sr-analytics" content="${escapeHtmlAttr(JSON.stringify(analyticsMeta))}">`);
  }
  for (const [name, content] of Object.entries(extraMeta || {})) {
    if (!name || content === undefined || content === null) continue;
    metas.push(`<meta name="${escapeHtmlAttr(name)}" content="${escapeHtmlAttr(content)}">`);
  }

  if (metas.length > 0 && html.includes('</head>')) {
    html = html.replace('</head>', `${metas.join('\n')}\n</head>`);
  }
  return html;
}

export function serveHtmlPage(req, res, targetPath, {
  version = '3.0.0',
  roomSlug = '',
  roomBaseMode = '',
  analyticsMeta = null,
  extraMeta = {},
  extraHeaders = {},
  statusCode = 200,
} = {}) {
  fs.readFile(targetPath, 'utf8', (err, raw) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const html = injectHtmlTokens(raw, { version, roomSlug, roomBaseMode, analyticsMeta, extraMeta });
    const body = Buffer.from(html, 'utf8');
    res.writeHead(statusCode, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...extraHeaders,
    });
    res.end(req && req.method === 'HEAD' ? undefined : body);
  });
}

export function createSlidingRateLimiter({ windowMs = 60_000, max = 30, maxKeys = 5000 } = {}) {
  const buckets = new Map();

  function sweep(now) {
    if (buckets.size <= maxKeys) return;
    for (const [k, list] of buckets.entries()) {
      const fresh = list.filter((ts) => now - ts < windowMs);
      if (fresh.length === 0) buckets.delete(k);
      else buckets.set(k, fresh);
    }
  }

  return {
    check(key, now = Date.now()) {
      const k = String(key || 'anon');
      const list = (buckets.get(k) || []).filter((ts) => now - ts < windowMs);
      if (list.length >= max) {
        buckets.set(k, list);
        return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, Math.ceil((windowMs - (now - list[0])) / 1000)) };
      }
      list.push(now);
      buckets.set(k, list);
      if (buckets.size > maxKeys) sweep(now);
      return { allowed: true, remaining: Math.max(0, max - list.length), retryAfterSec: 0 };
    },
    clear() {
      buckets.clear();
    },
  };
}

// ── 4-Class Visitor Classifier (Analytics Architecture v1 §4.1) ──
export function detectDeviceClass(ua = '') {
  const s = String(ua || '');
  if (/MicroMessenger/i.test(s)) return 'wechat';
  if (/iPhone|iPad|iPod/i.test(s)) return 'ios_safari';
  if (/Android/i.test(s) && /Chrome/i.test(s)) return 'android_chrome';
  if (/Mobile|Android/i.test(s)) return 'mobile_other';
  if (/Macintosh|Windows NT|X11|Linux x86_64/i.test(s)) return 'desktop';
  return 'other';
}

export function detectEntrySource(url, referer = '') {
  try {
    const src = (url?.searchParams?.get('src') || '').toLowerCase();
    if (src === 'qr' || src === 'qr_scan') return 'qr_scan';
    if (src === 'share') return 'share';
    if (url?.searchParams?.has('utm_source') || url?.searchParams?.has('gclid') || url?.searchParams?.has('fbclid')) {
      return 'utm';
    }
  } catch {
    // ignore
  }
  const ref = String(referer || '').toLowerCase();
  if (ref.includes('weixin') || ref.includes('wechat') || ref.includes('t.co') || ref.includes('xiaohongshu')) {
    return 'share';
  }
  return 'direct';
}

export function classifyVisitor(req, { url = null, isOperator = false } = {}) {
  const ua = String(req?.headers?.['user-agent'] || '');
  const method = String(req?.method || 'GET').toUpperCase();
  const previewFlag = url?.searchParams?.get('preview') === '1';
  const rawCountry = clean(String(req?.headers?.['cf-ipcountry'] || ''), 4).toUpperCase();
  const countryCode = /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== 'XX' && rawCountry !== 'T1'
    ? rawCountry
    : 'ZZ';
  const deviceClass = detectDeviceClass(ua);
  const entrySource = detectEntrySource(url, req?.headers?.referer || '');

  if (isOperator || previewFlag) {
    return { kind: 'operator', deviceClass, countryCode, entrySource };
  }
  if (SCANNER_UA_RE.test(ua) || (method === 'HEAD' && /MicroMessenger/i.test(ua))) {
    return { kind: 'scanner', deviceClass, countryCode, entrySource };
  }
  if (!ua || AUTOMATION_UA_RE.test(ua)) {
    return { kind: 'automation', deviceClass, countryCode, entrySource };
  }
  return { kind: 'visitor', deviceClass, countryCode, entrySource };
}

export function deriveDailyVisitorHash(tenantSalt, tenantId, rawKey, dayUtc = new Date().toISOString().slice(0, 10)) {
  return crypto
    .createHmac('sha256', `${tenantSalt || 'salt'}:${dayUtc}`)
    .update(`${tenantId}:${rawKey || 'anon'}`)
    .digest('hex')
    .slice(0, 20);
}

export function extractAttributionParams(url) {
  if (!url || !url.searchParams) return null;
  const out = {};
  let found = false;
  for (const key of ATTR_KEYS) {
    const val = clean(url.searchParams.get(key) || '', 80);
    if (val) {
      out[key] = val;
      found = true;
    }
  }
  return found ? out : null;
}
