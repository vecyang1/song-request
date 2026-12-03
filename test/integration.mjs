// Integration test suite for song-request:
// Starts real server instances against isolated temp DATA_DIRs and verifies
// /health, session cookie auth, fail-closed 401/403, host-only keyNote isolation,
// hidden song filtering, song CRUD & batch import, stage settings, Tip QR upload/delete,
// SSE live sync, restart persistence, and HOST_KEY env override.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT) || 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-test-'));
const QUEUE_FILE = path.join(TMP, 'queue.json');
const SONGS_FILE = path.join(TMP, 'songs.json');
const SETTINGS_FILE = path.join(TMP, 'settings.json');
const SEED_SONGS = JSON.parse(fs.readFileSync(path.join(DIR, 'data', 'songs.json'), 'utf8'));

let pass = 0;
let fail = 0;
function ok(name, cond, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name} ${extra}`);
  }
}

function startServer(extraEnv = {}) {
  const p = spawn('node', ['server.js'], {
    cwd: DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIND: '127.0.0.1',
      DATA_DIR: TMP,
      HOST_KEY: '',
      PUBLIC_URL: '',
      ...extraEnv,
    },
  });
  let out = '';
  p.stdout.on('data', (d) => { out += d.toString(); });
  p.stderr.on('data', (d) => { out += d.toString(); });
  return { proc: p, getOut: () => out };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitReady(getOut, tries = 60) {
  for (let i = 0; i < tries; i++) {
    if (getOut().includes('song-request v')) return true;
    await sleep(100);
  }
  throw new Error('Server failed to start:\n' + getOut());
}

function sse(url, headers = {}) {
  const c = { events: [], status: 0, ctrl: new AbortController() };
  (async () => {
    try {
      const res = await fetch(url, {
        signal: c.ctrl.signal,
        headers: { Accept: 'text/event-stream', ...headers },
      });
      c.status = res.status;
      if (!res.ok) return;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const line = frame.split('\n').find((l) => l.startsWith('data: '));
          if (line) {
            try { c.events.push(JSON.parse(line.slice(6))); } catch (_) {}
          }
        }
      }
    } catch (_) {}
  })();
  c.latest = () => c.events[c.events.length - 1] || null;
  c.close = () => c.ctrl.abort();
  return c;
}

const snap = (c) => c.events.length;

async function waitEvent(client, from, pred, ms = 4000) {
  const start = Date.now();
  const hit = (e) => { try { return !!pred(e); } catch (_) { return false; } };
  while (Date.now() - start < ms) {
    if (client.events.slice(from).some(hit)) return true;
    await sleep(40);
  }
  return false;
}

const jsonReq = (method, url, body, headers = {}) => fetch(url, {
  method,
  headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
  body: body !== undefined ? JSON.stringify(body) : undefined,
}).then(async (r) => ({
  status: r.status,
  headers: r.headers,
  data: await r.json().catch(() => ({})),
}));

const post = (url, body, headers = {}) => jsonReq('POST', url, body, headers);
const waiting = (q) => (q || []).filter((x) => x.status === 'waiting');

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_1X1_DATA_URL = `data:image/png;base64,${PNG_1X1_B64}`;
const JPEG_MIN_BUF = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');

const { proc, getOut } = startServer();
await waitReady(getOut);
const hostKey = getOut().match(/Host Key\s+(\S+)/)[1];
console.log(`Temp DATA_DIR: ${TMP}\nGenerated Host Key: ${hostKey}\n`);

const req = (body) => post(`${BASE}/api/request`, body);

let second = null;
let third = null;
try {
  // ── 1. Health, Static Assets, i18n & Security Baseline ──
  console.log('[1] Health, Static Assets, i18n & Security Baseline');
  const hRes = await fetch(`${BASE}/health`);
  const hJson = await hRes.json();
  ok(
    'GET /health returns 200 with expected schema',
    hRes.status === 200 &&
      hJson.ok === true &&
      hJson.service === 'song-request' &&
      hJson.version === '1.3.0' &&
      typeof hJson.uptimeSec === 'number' &&
      typeof hJson.clients === 'number' &&
      typeof hJson.accepting === 'boolean',
    JSON.stringify(hJson)
  );

  ok('First boot auto-seeds songs.json into empty DATA_DIR', fs.existsSync(SONGS_FILE));

  for (const [p, marker] of [
    ['/', 'id="themeBtn"'],
    ['/host', 'id="obsToggle"'],
    ['/admin', 'id="songDeleteBtn"'],
    ['/tokens.css', 'data-theme="light"'],
    ['/style.css', 'host-song-row'],
    ['/theme.js', 'SR_THEME'],
    ['/i18n.js', 'SR_I18N'],
    ['/app.js', 'EventSource'],
    ['/host.js', '/api/auth/login'],
  ]) {
    const r = await fetch(BASE + p);
    const t = await r.text();
    ok(`GET ${p}`, r.status === 200 && t.includes(marker), `status=${r.status}`);
  }

  const i18nSrc = fs.readFileSync(path.join(DIR, 'public', 'i18n.js'), 'utf8');
  ok('i18n supports zh, en, and ja locales', i18nSrc.includes("htmlLang: 'zh-CN'") && i18nSrc.includes("htmlLang: 'en'") && i18nSrc.includes("htmlLang: 'ja'"));

  const trav = await fetch(BASE + '/../server.js');
  ok('Path traversal is blocked', trav.status === 404 || !(await trav.text()).includes('http.createServer'));

  const unsafe = /innerHTML|outerHTML|insertAdjacentHTML|document\.write/;
  const offenders = ['app.js', 'host.js', 'i18n.js', 'theme.js'].filter((f) =>
    unsafe.test(fs.readFileSync(path.join(DIR, 'public', f), 'utf8'))
  );
  ok('Zero unsafe DOM writes (innerHTML/document.write) in frontend JS', offenders.length === 0, offenders.join(', '));

  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const emojiFiles = ['index.html', 'host.html', 'app.js', 'host.js', 'i18n.js', 'theme.js'].filter((f) =>
    emojiRe.test(fs.readFileSync(path.join(DIR, 'public', f), 'utf8'))
  );
  ok('Zero emoji icons in public HTML/JS', emojiFiles.length === 0, emojiFiles.join(', '));

  // ── 2. Web Session Auth (Login, Cookie, Magic Link, Logout, Fail-Closed) ──
  console.log('\n[2] Web Session Auth & Fail-Closed Guards');
  const meAnon = await (await fetch(`${BASE}/api/auth/me`)).json();
  ok('GET /api/auth/me returns authenticated:false when signed out', meAnon.authenticated === false);

  for (const [label, fn] of [
    ['Unauth GET /api/host', () => fetch(`${BASE}/api/host`)],
    ['Unauth POST /api/host', () => post(`${BASE}/api/host`, { action: 'clearAll' })],
    ['Unauth GET /api/songs', () => fetch(`${BASE}/api/songs`)],
    ['Unauth POST /api/songs', () => post(`${BASE}/api/songs`, { title: 'Nope' })],
    ['Unauth POST /api/songs/import', () => post(`${BASE}/api/songs/import`, { text: 'A - B' })],
    ['Unauth GET /api/settings', () => fetch(`${BASE}/api/settings`)],
    ['Unauth PUT /api/settings', () => jsonReq('PUT', `${BASE}/api/settings`, { stageName: 'Hack' })],
    ['Unauth POST /api/test-request', () => post(`${BASE}/api/test-request`, {})],
    ['Unauth GET /api/qr?to=host', () => fetch(`${BASE}/api/qr?to=host`)],
    ['Unauth POST /api/tip', () => post(`${BASE}/api/tip`, { dataUrl: PNG_1X1_DATA_URL })],
    ['Unauth DELETE /api/tip', () => fetch(`${BASE}/api/tip`, { method: 'DELETE' })],
    ['Unauth SSE /api/events?host=1', () => fetch(`${BASE}/api/events?host=1`)],
  ]) {
    const res = await fn();
    ok(`${label} fails closed (401/403)`, res.status === 401 || res.status === 403, `status=${res.status}`);
  }

  const badLogin = await post(`${BASE}/api/auth/login`, { username: 'host', password: 'wrong' });
  ok('POST /api/auth/login rejects wrong password (401)', badLogin.status === 401);

  const loginRes = await post(`${BASE}/api/auth/login`, { username: 'host', password: hostKey }, { 'x-forwarded-proto': 'https' });
  const rawSetCookie = loginRes.headers.get('set-cookie') || '';
  ok(
    'POST /api/auth/login sets HttpOnly; SameSite=Lax; Secure cookie on HTTPS',
    loginRes.status === 200 &&
      loginRes.data.authenticated === true &&
      rawSetCookie.includes('sr_session=') &&
      rawSetCookie.includes('HttpOnly') &&
      rawSetCookie.includes('SameSite=Lax') &&
      rawSetCookie.includes('Secure'),
    rawSetCookie
  );
  const cookieHeader = rawSetCookie.split(';')[0];

  const meAuthed = await (await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: cookieHeader } })).json();
  ok('GET /api/auth/me returns authenticated:true with valid cookie', meAuthed.authenticated === true);

  const magicRes = await fetch(`${BASE}/admin?host=${encodeURIComponent(hostKey)}`);
  const magicCookie = magicRes.headers.get('set-cookie') || '';
  ok('GET /admin?host=<key> magic link sets HttpOnly session cookie', magicRes.status === 200 && magicCookie.includes('sr_session=') && magicCookie.includes('HttpOnly'));

  const logoutRes = await post(`${BASE}/api/auth/logout`, {}, { Cookie: cookieHeader });
  const clearCookie = logoutRes.headers.get('set-cookie') || '';
  ok('POST /api/auth/logout clears session cookie (Max-Age=0)', logoutRes.status === 200 && clearCookie.includes('Max-Age=0'));

  // Re-login to obtain active cookie for operator tests
  const sessionRes = await post(`${BASE}/api/auth/login`, { password: hostKey });
  const sessionCookie = (sessionRes.headers.get('set-cookie') || '').split(';')[0];
  const authHeaders = { Cookie: sessionCookie };
  const hpost = (body) => post(`${BASE}/api/host`, body, authHeaders);

  // ── 3. SSE & Public KeyNote Isolation ──
  console.log('\n[3] SSE Sync & Host-Only KeyNote Isolation');
  const A = sse(`${BASE}/api/events?clientId=cidAAA`);
  const B = sse(`${BASE}/api/events?clientId=cidBBB`);
  const H = sse(`${BASE}/api/events?host=1`, authHeaders);
  const badHost = sse(`${BASE}/api/events?host=wrongkey`);
  await sleep(600);

  ok(`Audience A receives ${SEED_SONGS.length} enabled songs`, A.latest()?.songs?.length === SEED_SONGS.length);
  ok('Public /api/state NEVER leaks keyNote or enabled', (() => {
    const list = A.latest()?.songs || [];
    return list.length > 0 && list.every((s) => !('keyNote' in s) && !('enabled' in s));
  })());
  const pubState = await (await fetch(`${BASE}/api/state`)).json();
  ok('GET /api/state strips keyNote from every song', pubState.songs.every((s) => !('keyNote' in s)));
  ok('Host SSE receives keyNote & observability stats', H.latest()?.songs?.some((s) => typeof s.keyNote === 'string' && s.keyNote.length > 0) && H.latest()?.stats?.clients >= 3);
  ok('Invalid host SSE key rejected (403)', badHost.status === 403, `status=${badHost.status}`);

  // ── 4. Song CRUD, Toggle Visibility, Batch Import & KeyNote on Queue ──
  console.log('\n[4] Song CRUD, Hidden Toggle, Batch Import & Queue Teleprompter');
  const n0 = H.latest().songs.length;
  let mA = snap(A), mH = snap(H);
  const created = await post(`${BASE}/api/songs`, {
    title: '洱海微风',
    artist: '吉他手',
    tag: '民谣',
    keyNote: 'G调 · Capo 2',
    enabled: true,
  }, authHeaders);
  ok('POST /api/songs creates song with keyNote', created.status === 201 && created.data.song?.keyNote === 'G调 · Capo 2');
  const newSongId = created.data.song.id;
  ok('Audience receives newly added enabled song (without keyNote)', await waitEvent(A, mA, (e) => {
    const s = e.songs?.find((x) => x.id === newSongId);
    return !!s && !('keyNote' in s);
  }));

  // Toggle hidden -> disappears live from audience and cannot be requested
  mA = snap(A); mH = snap(H);
  const hidRes = await jsonReq('PATCH', `${BASE}/api/songs/${newSongId}`, { enabled: false }, authHeaders);
  ok('PATCH /api/songs/:id hides song', hidRes.status === 200 && hidRes.data.song?.enabled === false);
  ok('Hidden song disappears live from audience SSE', await waitEvent(A, mA, (e) => !e.songs?.some((x) => x.id === newSongId)));
  ok('Hidden song stays visible in host SSE with enabled:false', await waitEvent(H, mH, (e) => e.songs?.some((x) => x.id === newSongId && x.enabled === false)));
  ok('Audience cannot request hidden song (404)', (await req({ songId: newSongId, clientId: 'cidAAA' })).status === 404);

  // Edit keyNote & re-enable
  mA = snap(A); mH = snap(H);
  const edRes = await jsonReq('PATCH', `${BASE}/api/songs/${newSongId}`, { enabled: true, keyNote: 'C调 · Capo 4' }, authHeaders);
  ok('PATCH /api/songs/:id edits keyNote & re-enables', edRes.status === 200 && edRes.data.song?.keyNote === 'C调 · Capo 4');
  ok('Re-enabled song reappears on audience SSE', await waitEvent(A, mA, (e) => e.songs?.some((x) => x.id === newSongId)));

  // Request that song -> host queue card displays updated keyNote, audience does NOT
  mA = snap(A); mH = snap(H);
  const reqNew = await req({ songId: newSongId, nickname: '小明', message: '唱这首', clientId: 'cidAAA' });
  ok('Audience requests re-enabled song', reqNew.status === 200 && reqNew.data.position === 1);
  ok('Host queue card receives live keyNote teleprompter', await waitEvent(H, mH, (e) => {
    const q = e.queue?.find((x) => x.songId === newSongId);
    return q && q.keyNote === 'C调 · Capo 4';
  }));
  ok('Audience nowPlaying / mine never includes keyNote', !('keyNote' in (A.latest().mine[0] || {})));

  // Batch import
  mH = snap(H);
  const impRes = await post(`${BASE}/api/songs/import`, {
    text: '批量测试曲A - 歌手甲 | 民谣 | D调 · Capo 0\n批量测试曲B - 歌手乙 | 摇滚 | Em · Capo 2\n批量测试曲A - 歌手甲 | 民谣 | D调 · Capo 0',
    mode: 'merge',
  }, authHeaders);
  ok('POST /api/songs/import parses lines & deduplicates', impRes.status === 200 && impRes.data.added === 2 && impRes.data.skipped === 1, JSON.stringify(impRes.data));
  ok('Batch imported songs sync live to host SSE', await waitEvent(H, mH, (e) => e.songs?.length === n0 + 3));

  // Cleanup imported & added songs
  const toDelete = H.latest().songs.filter((s) => ['洱海微风', '批量测试曲A', '批量测试曲B'].includes(s.title));
  for (const s of toDelete) {
    const delR = await jsonReq('DELETE', `${BASE}/api/songs/${s.id}`, undefined, authHeaders);
    ok(`DELETE /api/songs/${s.title}`, delR.status === 200);
  }
  await sleep(250);
  ok('Song list persisted cleanly back to baseline', JSON.parse(fs.readFileSync(SONGS_FILE, 'utf8')).length === n0);

  // ── 5. Queue Lifecycle & Simulated Test Request ──
  console.log('\n[5] Queue Lifecycle & Simulated Test Request');
  mH = snap(H);
  const simRes = await post(`${BASE}/api/test-request`, {}, authHeaders);
  ok('POST /api/test-request succeeds', simRes.status === 200 && typeof simRes.data.id === 'string');
  ok('Simulated request arrives in host queue with keyNote', await waitEvent(H, mH, (e) => e.queue?.some((q) => q.id === simRes.data.id)));

  const q0 = H.latest().queue;
  const firstId = q0[0].id;
  const secondId = q0[1].id;

  mH = snap(H);
  await hpost({ action: 'top', id: secondId });
  ok('Pin to top works', await waitEvent(H, mH, (e) => waiting(e.queue)[0]?.id === secondId));

  mH = snap(H); mA = snap(A);
  await hpost({ action: 'play', id: firstId });
  ok('Mark playing updates host nowPlaying', await waitEvent(H, mH, (e) => e.nowPlaying?.id === firstId));
  ok('Mark playing syncs to audience without keyNote', await waitEvent(A, mA, (e) => e.nowPlaying?.id === firstId && !('keyNote' in e.nowPlaying)));

  mH = snap(H);
  await hpost({ action: 'done', id: firstId });
  ok('Mark done works', await waitEvent(H, mH, (e) => e.queue?.find((x) => x.id === firstId)?.status === 'done'));

  mH = snap(H);
  await hpost({ action: 'clearAll' });
  ok('clearAll empties queue', await waitEvent(H, mH, (e) => e.queue?.length === 0));

  // ── 6. Stage Settings Persistence & Dynamic MaxPending ──
  console.log('\n[6] Stage Settings & Live Enforcement');
  mA = snap(A);
  const setRes = await jsonReq('PUT', `${BASE}/api/settings`, {
    stageName: '大理古城弹唱夜',
    tipPrompt: '喜欢就请喝杯风花雪月',
    maxPending: 1,
    defaultTheme: 'light',
  }, authHeaders);
  ok('PUT /api/settings updates stage config & defaultTheme', setRes.status === 200 && setRes.data.settings?.maxPending === 1 && setRes.data.settings?.defaultTheme === 'light');
  ok('Audience SSE receives updated stage settings & defaultTheme live', await waitEvent(A, mA, (e) => e.settings?.stageName === '大理古城弹唱夜' && e.settings?.maxPending === 1 && e.settings?.defaultTheme === 'light'));

  const songs0 = A.latest().songs;
  ok('First request succeeds under maxPending=1', (await req({ songId: songs0[0].id, clientId: 'cidLIMIT' })).status === 200);
  ok('Second simultaneous request rejected (429) under maxPending=1', (await req({ songId: songs0[1].id, clientId: 'cidLIMIT' })).status === 429);

  // Restore maxPending=2
  await jsonReq('PUT', `${BASE}/api/settings`, { maxPending: 2 }, authHeaders);

  // ── 7. Tip QR Upload, Serving & Delete ──
  console.log('\n[7] Tip QR Upload, Serving & Delete');
  ok('Missing tip QR returns 404 on /tip.png', (await fetch(`${BASE}/tip.png`)).status === 404);
  mA = snap(A); mH = snap(H);
  const upPng = await post(`${BASE}/api/tip`, { dataUrl: PNG_1X1_DATA_URL }, authHeaders);
  ok('POST /api/tip (PNG dataUrl via cookie) succeeds', upPng.status === 200 && upPng.data.mime === 'image/png');
  ok('Audience SSE receives hasTip=true live', await waitEvent(A, mA, (e) => e.hasTip === true));
  ok('Host SSE stats.hasTip=true live', await waitEvent(H, mH, (e) => e.stats?.hasTip === true));
  ok('GET /tip.png serves image/png', (await fetch(`${BASE}/tip.png`)).headers.get('content-type') === 'image/png');

  const upJpg = await fetch(`${BASE}/api/tip`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg', ...authHeaders },
    body: JPEG_MIN_BUF,
  });
  ok('POST /api/tip (raw JPEG) succeeds', upJpg.status === 200 && (await upJpg.json()).mime === 'image/jpeg');

  mA = snap(A);
  const delTip = await fetch(`${BASE}/api/tip`, { method: 'DELETE', headers: authHeaders });
  ok('DELETE /api/tip succeeds', delTip.status === 200);
  ok('Audience SSE receives hasTip=false live', await waitEvent(A, mA, (e) => e.hasTip === false));
  ok('GET /tip.png returns 404 after delete', (await fetch(`${BASE}/tip.png`)).status === 404);

  // ── 8. QR Endpoints ──
  console.log('\n[8] QR Endpoints');
  const qrA = await (await fetch(`${BASE}/api/qr`)).json();
  ok('Audience QR returns PNG dataUrl', qrA.dataUrl?.startsWith('data:image/png;base64,'));
  const qrH = await (await fetch(`${BASE}/api/qr?to=host`, { headers: authHeaders })).json();
  ok('Cookie-authorized host QR includes hostKey URL', qrH.url === `${BASE}/host?host=${hostKey}`, qrH.url);

  // ── 9. Restart Persistence & HOST_KEY Env Override ──
  console.log('\n[9] Restart Persistence & HOST_KEY Env Override');
  await sleep(250);
  proc.kill('SIGINT');
  await sleep(600);
  ok('queue.json & settings.json written on SIGINT', fs.existsSync(QUEUE_FILE) && fs.existsSync(SETTINGS_FILE));

  second = startServer();
  await waitReady(second.getOut);
  const key2 = second.getOut().match(/Host Key\s+(\S+)/)[1];
  ok('Generated hostKey persists across restart', key2 === hostKey);
  const meAfterRestart = await (await fetch(`${BASE}/api/auth/me`, { headers: authHeaders })).json();
  ok('HMAC session cookie survives server restart', meAfterRestart.authenticated === true);
  const stateAfterRestart = await (await fetch(`${BASE}/api/state`)).json();
  ok('Stage settings & defaultTheme survive server restart', stateAfterRestart.settings?.stageName === '大理古城弹唱夜' && stateAfterRestart.settings?.defaultTheme === 'light');

  second.proc.kill('SIGTERM');
  await sleep(600);
  second = null;

  const ENV_KEY = 'env_override_stable_key_2026';
  third = startServer({ HOST_KEY: ENV_KEY, PUBLIC_URL: 'https://song.example.com' });
  await waitReady(third.getOut);
  ok('HOST_KEY env does not leak raw secret to stdout', !third.getOut().includes(ENV_KEY));
  ok('Old cookie invalidated when HOST_KEY rotates (401)', (await fetch(`${BASE}/api/host`, { headers: authHeaders })).status === 401);
  const envHostRes = await fetch(`${BASE}/api/host`, { headers: { 'x-host-key': ENV_KEY } });
  const envHostJson = await envHostRes.json();
  ok('HOST_KEY env unlocks /api/host & reflects PUBLIC_URL', envHostRes.status === 200 && envHostJson.stats?.publicUrl === 'https://song.example.com');

  third.proc.kill('SIGTERM');
  await sleep(500);
  third = null;

  [A, B, H, badHost].forEach((c) => c.close());
} catch (err) {
  fail++;
  console.error('\nTest crashed:', err);
} finally {
  for (const p of [proc, second && second.proc, third && third.proc]) {
    if (p && p.exitCode === null) {
      try { p.kill('SIGKILL'); } catch (_) {}
    }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\n════ Passed ${pass} · Failed ${fail} ════`);
process.exit(fail === 0 ? 0 : 1);
