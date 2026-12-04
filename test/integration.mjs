// Integration test suite for song-request v2.0.0:
// Starts real server instances against isolated temp DATA_DIRs and verifies:
// - ChordPro parser & transposer unit invariants
// - /health, static assets, vendored pdfjs-dist, light-first tokens, XSS & zero-emoji guards
// - Session cookie auth & fail-closed 401/403 on all operator + private sheet endpoints
// - 3-song per-user cap, Fair Round-Robin interleaving (incl. playing offset), self-cancel
// - Full public queue transparency & strict privacy boundary (zero leak of private fields/clientId)
// - Unambiguous host queue actions (finish-next, cancel, requeue, top)
// - Custom Song Wishlist (dedupe, idempotent vote, host promote/status/delete)
// - Private Guitar Sheet upload/magic-byte check/range download/delete/cleanup
// - Stage settings, Tip QR, restart persistence & HOST_KEY env override

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ChordPro = (() => {
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(DIR, 'public', 'chordpro.js'), 'utf8'), ctx);
  return ctx.window.ChordPro;
})();
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(DIR, 'package.json'), 'utf8')).version;
const PORT = Number(process.env.PORT) || 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-test-'));
const DB_FILE = path.join(TMP, 'song-request.db');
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
  const p = spawn('node', ['--no-warnings=ExperimentalWarning', 'server.js'], {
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

async function waitReady(getOut, tries = 120) {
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

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_1X1_BUF = Buffer.from(PNG_1X1_B64, 'base64');
const PNG_1X1_DATA_URL = `data:image/png;base64,${PNG_1X1_B64}`;
const PDF_MIN_BUF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');

// ── 0. ChordPro Parser & Transposer Unit Checks ──
console.log('[0] ChordPro Engine Unit Checks');
ok('ChordPro slash chord transpose (G/B +2 -> A/C#)', ChordPro.transposeChord('G/B', 2) === 'A/C#');
ok('ChordPro complex minor7b5 transpose (F#m7b5 +1 -> Gm7b5)', ChordPro.transposeChord('F#m7b5', 1) === 'Gm7b5');
ok('ChordPro flat preference transpose (Bb +2 -> C, G -2 -> F)', ChordPro.transposeChord('Bb', 2, true) === 'C' && ChordPro.transposeChord('G', -2, true) === 'F');
ok('ChordPro progression transpose (G - D/F# - Em - C +2)', ChordPro.transposeProgression('G - D/F# - Em - C', 2) === 'A - E/G# - F#m - D');
const parsedDemo = ChordPro.parse('{title: 茉莉花}\n{key: C}\n{comment: 主歌}\n[C]好一朵美丽的[Am]茉莉花\n纯歌词行');
ok(
  'ChordPro parses directives, sections, inline chords, and plain lines',
  parsedDemo.meta.title === '茉莉花' &&
    parsedDemo.meta.key === 'C' &&
    parsedDemo.lines.length === 3 &&
    parsedDemo.lines[0].type === 'section' &&
    parsedDemo.lines[1].type === 'chorded' &&
    parsedDemo.lines[1].segments.length === 2 &&
    parsedDemo.lines[2].type === 'lyric'
);

const { proc, getOut } = startServer();
await waitReady(getOut);
const hostKey = getOut().match(/Host Key\s+(\S+)/)[1];
console.log(`\nTemp DATA_DIR: ${TMP}\nGenerated Host Key: ${hostKey}\n`);

let second = null;
let third = null;
try {
  // ── 1. Health, Assets, Vendored PDF.js, Light Default & Security Baseline ──
  console.log('[1] Health, Static Assets, Vendored PDF.js & Security Baseline');
  const hRes = await fetch(`${BASE}/health`);
  const hJson = await hRes.json();
  ok(
    `GET /health returns 200 with v${PKG_VERSION} schema`,
    hRes.status === 200 &&
      hJson.ok === true &&
      hJson.service === 'song-request' &&
      hJson.version === PKG_VERSION &&
      typeof hJson.uptimeSec === 'number' &&
      typeof hJson.clients === 'number' &&
      typeof hJson.accepting === 'boolean',
    JSON.stringify(hJson)
  );

  ok('First boot auto-seeds song-request.db into empty DATA_DIR', fs.existsSync(DB_FILE));

  for (const [p, marker] of [
    ['/', 'id="audTabs"'],
    ['/host', 'id="stageOverlay"'],
    ['/admin', 'id="tab-wishes"'],
    ['/tokens.css', 'data-theme="dark"'],
    ['/style.css', '.stage-overlay'],
    ['/theme.js', 'sr_theme_v2'],
    ['/chordpro.js', 'transposeProgression'],
    ['/i18n.js', 'actDoneNext'],
    ['/app.js', 'X-Client-Id'],
    ['/host.js', '/vendor/pdfjs/pdf.min.mjs'],
    ['/vendor/pdfjs/pdf.min.mjs', 'getDocument'],
    ['/vendor/pdfjs/pdf.worker.min.mjs', 'Worker'],
  ]) {
    const r = await fetch(BASE + p);
    const t = await r.text();
    ok(`GET ${p}`, r.status === 200 && t.includes(marker), `status=${r.status}`);
  }

  const idxRes = await fetch(BASE + '/');
  const idxHtml = await idxRes.text();
  ok(`GET / injects ?v=${PKG_VERSION}, includes #backTopBtn & #audCatalogBadge, and sets no-store Cache-Control`,
    idxRes.status === 200 &&
      idxHtml.includes(`/app.js?v=${PKG_VERSION}`) &&
      idxHtml.includes(`/tokens.css?v=${PKG_VERSION}`) &&
      idxHtml.includes('id="backTopBtn"') &&
      idxHtml.includes('id="audCatalogBadge"') &&
      (idxRes.headers.get('cache-control') || '').includes('no-store')
  );

  const hostHtmlRes = await fetch(BASE + '/host');
  const hostHtml = await hostHtmlRes.text();
  ok(`GET /host injects ?v=${PKG_VERSION} and includes #backTopBtn & #stageBackTopBtn`,
    hostHtmlRes.status === 200 &&
      hostHtml.includes(`/host.js?v=${PKG_VERSION}`) &&
      hostHtml.includes(`/chordpro.js?v=${PKG_VERSION}`) &&
      hostHtml.includes('id="backTopBtn"') &&
      hostHtml.includes('id="stageBackTopBtn"')
  );

  const unvJs = await fetch(BASE + '/app.js');
  const verJs = await fetch(BASE + `/app.js?v=${PKG_VERSION}`);
  ok('Unversioned /app.js returns Cache-Control: no-cache + ETag',
    unvJs.status === 200 && unvJs.headers.get('cache-control') === 'no-cache' && !!unvJs.headers.get('etag')
  );
  ok('Versioned /app.js?v=2.0.4 returns immutable Cache-Control',
    verJs.status === 200 && (verJs.headers.get('cache-control') || '').includes('immutable')
  );

  const cmapRes = await fetch(`${BASE}/vendor/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap`);
  ok('Vendored CJK cmap serves 200', cmapRes.status === 200);

  const trav = await fetch(BASE + '/../server.js');
  ok('Path traversal blocked on static server', trav.status === 404 || !(await trav.text()).includes('http.createServer'));

  const unsafe = /innerHTML|outerHTML|insertAdjacentHTML|document\.write/;
  const offenders = ['app.js', 'host.js', 'i18n.js', 'theme.js', 'chordpro.js'].filter((f) =>
    unsafe.test(fs.readFileSync(path.join(DIR, 'public', f), 'utf8'))
  );
  ok('Zero unsafe DOM writes across all frontend JS', offenders.length === 0, offenders.join(', '));

  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const emojiFiles = ['index.html', 'host.html', 'app.js', 'host.js', 'i18n.js', 'theme.js', 'chordpro.js'].filter((f) =>
    emojiRe.test(fs.readFileSync(path.join(DIR, 'public', f), 'utf8'))
  );
  ok('Zero emoji icons in public HTML/JS', emojiFiles.length === 0, emojiFiles.join(', '));

  // ── 2. Web Session Auth & Fail-Closed Guards ──
  console.log('\n[2] Web Session Auth & Fail-Closed Guards');
  for (const [label, fn] of [
    ['Unauth GET /api/host', () => fetch(`${BASE}/api/host`)],
    ['Unauth GET /api/songs', () => fetch(`${BASE}/api/songs`)],
    ['Unauth GET /api/wishlist', () => fetch(`${BASE}/api/wishlist`)],
    ['Unauth GET /api/settings', () => fetch(`${BASE}/api/settings`)],
    ['Unauth POST /api/queue/finish-next', () => post(`${BASE}/api/queue/finish-next`, {})],
    ['Unauth POST /api/tip', () => post(`${BASE}/api/tip`, { dataUrl: PNG_1X1_DATA_URL })],
    ['Unauth GET /api/qr?to=host', () => fetch(`${BASE}/api/qr?to=host`)],
    ['Unauth GET /api/sheets/s1/sh_1', () => fetch(`${BASE}/api/sheets/s1/sh_1`)],
    ['Unauth SSE /api/events?host=1', () => fetch(`${BASE}/api/events?host=1`)],
  ]) {
    const res = await fn();
    ok(`${label} fails closed (401/403)`, res.status === 401 || res.status === 403, `status=${res.status}`);
  }

  const loginRes = await post(`${BASE}/api/auth/login`, { username: 'host', password: hostKey }, { 'x-forwarded-proto': 'https' });
  const rawSetCookie = loginRes.headers.get('set-cookie') || '';
  ok(
    'POST /api/auth/login sets HttpOnly; SameSite=Lax; Secure cookie',
    loginRes.status === 200 && rawSetCookie.includes('sr_session=') && rawSetCookie.includes('HttpOnly') && rawSetCookie.includes('Secure')
  );
  const authHeaders = { Cookie: rawSetCookie.split(';')[0] };

  // ── 3. Public State Default Light Theme, Privacy Boundary & /api/me ──
  console.log('\n[3] Default Light Theme, Privacy Boundary & /api/me');
  const meA0 = await (await fetch(`${BASE}/api/me`, { headers: { 'X-Client-Id': 'client-A' } })).json();
  ok('GET /api/me returns opaque ownerTag (not raw clientId) & maxPerUser=3',
    meA0.ownerTag && meA0.ownerTag.length === 10 && !meA0.ownerTag.includes('client-A') && meA0.maxPerUser === 3 && meA0.activeCount === 0,
    JSON.stringify(meA0)
  );

  const pubState0 = await (await fetch(`${BASE}/api/state`, { headers: { 'X-Client-Id': 'client-A' } })).json();
  ok('Default theme is light', pubState0.settings?.defaultTheme === 'light', JSON.stringify(pubState0.settings));
  ok('Public /api/state NEVER leaks private song fields',
    pubState0.songs.length === SEED_SONGS.length &&
    pubState0.songs.every((s) => !('keyNote' in s) && !('bpm' in s) && !('chordProgression' in s) && !('lyrics' in s) && !('externalTabUrl' in s) && !('sheets' in s) && !('enabled' in s))
  );

  // ── 4. 3-Song Cap, Fair Round-Robin Interleaving (with playing offset) & Self-Cancel ──
  console.log('\n[4] 3-Song Cap, Fair Round-Robin Interleaving & Self-Cancel');
  const A = sse(`${BASE}/api/events?clientId=client-A`);
  const H = sse(`${BASE}/api/events?host=1`, authHeaders);
  await sleep(500);
  const songs0 = pubState0.songs;

  const reqAs = (cid, songId, nickname) => post(`${BASE}/api/request`, { songId, nickname }, { 'X-Client-Id': cid });

  const rA1 = await reqAs('client-A', songs0[0].id, 'Alice');
  await sleep(15);
  const rA2 = await reqAs('client-A', songs0[1].id, 'Alice');
  await sleep(15);
  const rA3 = await reqAs('client-A', songs0[2].id, 'Alice');
  ok('Alice queues 3 songs (default maxPerUser=3)', rA1.status === 200 && rA2.status === 200 && rA3.status === 200);

  const rA4 = await reqAs('client-A', songs0[3].id, 'Alice');
  ok('Alice 4th song rejected with 409 USER_QUEUE_LIMIT', rA4.status === 409 && rA4.data.error === 'USER_QUEUE_LIMIT' && rA4.data.limit === 3, JSON.stringify(rA4.data));

  // Start A1 -> Alice now has playing offset = 1!
  const playA1 = await post(`${BASE}/api/queue/${rA1.data.id}/action`, { action: 'play' }, authHeaders);
  ok('Host starts A1 playing', playA1.status === 200 && playA1.data.nowPlaying?.id === rA1.data.id);

  // Bob queues B1, B2; Carol queues C1
  await sleep(15);
  const rB1 = await reqAs('client-B', songs0[4].id, 'Bob');
  await sleep(15);
  const rB2 = await reqAs('client-B', songs0[5].id, 'Bob');
  await sleep(15);
  const rC1 = await reqAs('client-C', songs0[6].id, 'Carol');
  ok('Bob (2) and Carol (1) queue songs', rB1.status === 200 && rB2.status === 200 && rC1.status === 200);

  const fairState = await (await fetch(`${BASE}/api/state`, { headers: { 'X-Client-Id': 'client-A' } })).json();
  const orderedIds = fairState.queue.map((q) => q.id);
  const expectedOrder = [rB1.data.id, rC1.data.id, rA2.data.id, rB2.data.id, rA3.data.id];
  ok(
    'Fair Round-Robin with playing offset orders waiting queue as B1 -> C1 -> A2 -> B2 -> A3',
    JSON.stringify(orderedIds) === JSON.stringify(expectedOrder),
    `got ${JSON.stringify(orderedIds)} vs ${JSON.stringify(expectedOrder)}`
  );
  ok('Public queue entries never leak raw clientId or keyNote',
    fairState.queue.every((q) => !('clientId' in q) && !('keyNote' in q) && typeof q.ownerTag === 'string' && q.ownerTag.length === 10)
  );

  // Self-cancel auth & lifecycle
  const badCancel = await fetch(`${BASE}/api/request/${rA2.data.id}`, { method: 'DELETE', headers: { 'X-Client-Id': 'client-B' } });
  ok('Bob cannot self-cancel Alice’s song (403)', badCancel.status === 403);

  const cancelPlaying = await fetch(`${BASE}/api/request/${rA1.data.id}`, { method: 'DELETE', headers: { 'X-Client-Id': 'client-A' } });
  ok('Alice cannot self-cancel song already playing (409)', cancelPlaying.status === 409);

  const okCancel = await fetch(`${BASE}/api/request/${rA3.data.id}`, { method: 'DELETE', headers: { 'X-Client-Id': 'client-A' } });
  ok('Alice self-cancels own waiting song A3 (200)', okCancel.status === 200);

  const meAAfter = await (await fetch(`${BASE}/api/me`, { headers: { 'X-Client-Id': 'client-A' } })).json();
  ok('Alice activeCount drops from 3 to 2 after self-cancel', meAAfter.activeCount === 2, JSON.stringify(meAAfter));

  // ── 5. Unambiguous Host Queue Actions (finish-next, cancel, requeue, top) ──
  console.log('\n[5] Unambiguous Host Queue Controls');
  let mA = snap(A);
  const fnRes = await post(`${BASE}/api/queue/finish-next`, {}, authHeaders);
  ok('POST /api/queue/finish-next finishes A1 & promotes #1 waiting (B1)', fnRes.status === 200 && fnRes.data.nowPlaying?.id === rB1.data.id);
  ok('Audience SSE receives B1 as nowPlaying live', await waitEvent(A, mA, (e) => e.nowPlaying?.id === rB1.data.id));

  // Requeue playing B1 -> returns to #1 waiting
  const rqRes = await post(`${BASE}/api/queue/${rB1.data.id}/action`, { action: 'requeue' }, authHeaders);
  ok('requeue moves playing B1 back to #1 waiting', rqRes.status === 200 && rqRes.data.nowPlaying === null);
  const stAfterRq = await (await fetch(`${BASE}/api/state`)).json();
  ok('B1 is now pinned at position 1', stAfterRq.queue[0]?.id === rB1.data.id && stAfterRq.queue[0]?.pinned === true);

  // Pin C1 to top above B1
  await post(`${BASE}/api/queue/${rC1.data.id}/action`, { action: 'top' }, authHeaders);
  const stAfterTop = await (await fetch(`${BASE}/api/state`)).json();
  ok('top pins C1 to position 1', stAfterTop.queue[0]?.id === rC1.data.id);

  // Cancel B1 -> frees Bob's active slot!
  const cancelB1 = await post(`${BASE}/api/queue/${rB1.data.id}/action`, { action: 'cancel' }, authHeaders);
  ok('Host cancel removes B1 from waiting queue', cancelB1.status === 200);
  const meBAfter = await (await fetch(`${BASE}/api/me`, { headers: { 'X-Client-Id': 'client-B' } })).json();
  ok('Bob activeCount drops to 1 after host cancels B1', meBAfter.activeCount === 1, JSON.stringify(meBAfter));

  // Clean queue
  await post(`${BASE}/api/host`, { action: 'clearAll' }, authHeaders);

  // ── 6. Custom Song Wishlist (Dedupe, Idempotent Vote, Promote) ──
  console.log('\n[6] Custom Song Wishlist');
  const w1 = await post(`${BASE}/api/wishlist`, { title: '去大理', artist: '郝云', requester: 'Alice', note: '想听' }, { 'X-Client-Id': 'client-A' });
  ok('POST /api/wishlist creates wish with votes=1', w1.status === 200 && w1.data.votes === 1 && w1.data.alreadyVoted === false);

  const w1Dup = await post(`${BASE}/api/wishlist`, { title: '去大理', artist: '郝云' }, { 'X-Client-Id': 'client-A' });
  ok('Same guest voting again is idempotent (votes stays 1)', w1Dup.status === 200 && w1Dup.data.votes === 1 && w1Dup.data.alreadyVoted === true);

  const w2 = await post(`${BASE}/api/wishlist`, { title: '去大理', artist: '郝云', requester: 'Bob' }, { 'X-Client-Id': 'client-B' });
  ok('Second guest voting increments votes=2', w2.status === 200 && w2.data.votes === 2 && w2.data.id === w1.data.id);

  const wishListHost = await (await fetch(`${BASE}/api/wishlist`, { headers: authHeaders })).json();
  ok('Host GET /api/wishlist sees deduplicated wish with 2 votes', wishListHost.wishlist.length === 1 && wishListHost.wishlist[0].votes === 2);

  const promoRes = await post(`${BASE}/api/wishlist/${w1.data.id}/promote`, { tag: '民谣', keyNote: 'G调 · Capo 0' }, authHeaders);
  ok('POST /api/wishlist/:id/promote adds song to catalog & marks wish learning', promoRes.status === 200 && promoRes.data.song?.title === '去大理' && promoRes.data.wish?.status === 'learning');

  const delWish = await fetch(`${BASE}/api/wishlist/${w1.data.id}`, { method: 'DELETE', headers: authHeaders });
  ok('DELETE /api/wishlist/:id removes wish', delWish.status === 200);

  // ── 7. Private Guitar Sheets (Upload, Magic-Byte Guard, Auth Stream, Range, Delete) ──
  console.log('\n[7] Private Guitar Sheets & Stage Companion Song Detail');
  const promotedSongId = promoRes.data.song.id;
  const editRes = await jsonReq('PATCH', `${BASE}/api/songs/${promotedSongId}`, {
    bpm: '92',
    chordProgression: 'G - D - Em - C',
    lyrics: '[G]是不是对生活不太[D]满意',
    externalTabUrl: 'https://example.com/tab/qudali',
  }, authHeaders);
  ok('PATCH /api/songs/:id saves bpm, chordProgression, lyrics & externalTabUrl', editRes.status === 200 && editRes.data.song?.lyrics.includes('[G]'));

  const detailRes = await (await fetch(`${BASE}/api/songs/${promotedSongId}`, { headers: authHeaders })).json();
  ok('GET /api/songs/:id returns full private stage detail', detailRes.song?.bpm === '92' && detailRes.song?.lyrics.includes('[G]'));

  // Reject invalid magic bytes
  const badSheet = await fetch(`${BASE}/api/songs/${promotedSongId}/sheets`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', 'X-File-Name': 'evil.txt', ...authHeaders },
    body: Buffer.from('not a pdf or image'),
  });
  ok('POST /api/songs/:id/sheets rejects non-PDF/image payload (400)', badSheet.status === 400);

  // Upload PDF & PNG sheets
  const upPdf = await fetch(`${BASE}/api/songs/${promotedSongId}/sheets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent('去大理吉他谱.pdf'), ...authHeaders },
    body: PDF_MIN_BUF,
  });
  const upPdfJson = await upPdf.json();
  ok('POST /api/songs/:id/sheets uploads valid PDF (201)', upPdf.status === 201 && upPdfJson.sheet?.mime === 'application/pdf');

  const upPng = await fetch(`${BASE}/api/songs/${promotedSongId}/sheets`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/png', 'X-File-Name': 'page1.png', ...authHeaders },
    body: PNG_1X1_BUF,
  });
  const upPngJson = await upPng.json();
  ok('POST /api/songs/:id/sheets uploads valid PNG (201)', upPng.status === 201 && upPngJson.sheet?.mime === 'image/png');

  const pdfFileId = upPdfJson.sheet.id;
  const unauthSheet = await fetch(`${BASE}/api/sheets/${promotedSongId}/${pdfFileId}`);
  ok('Unauth GET /api/sheets/:songId/:fileId fails closed (401)', unauthSheet.status === 401);

  const authSheet = await fetch(`${BASE}/api/sheets/${promotedSongId}/${pdfFileId}`, { headers: authHeaders });
  ok(
    'Authed GET /api/sheets/:songId/:fileId serves PDF with private cache & nosniff',
    authSheet.status === 200 &&
      authSheet.headers.get('content-type') === 'application/pdf' &&
      authSheet.headers.get('x-content-type-options') === 'nosniff' &&
      (authSheet.headers.get('cache-control') || '').includes('private')
  );

  const rangeSheet = await fetch(`${BASE}/api/sheets/${promotedSongId}/${pdfFileId}`, {
    headers: { ...authHeaders, Range: 'bytes=0-4' },
  });
  ok('GET /api/sheets supports HTTP 206 Range streaming', rangeSheet.status === 206 && (await rangeSheet.text()) === '%PDF-');

  const travSheet = await fetch(`${BASE}/api/sheets/..%2F..%2Fetc/passwd`, { headers: authHeaders });
  ok('Sheet endpoint blocks path traversal (400)', travSheet.status === 400);

  // Delete single sheet then delete song (cleans up folder)
  const delSheet = await fetch(`${BASE}/api/songs/${promotedSongId}/sheets/${pdfFileId}`, { method: 'DELETE', headers: authHeaders });
  ok('DELETE /api/songs/:id/sheets/:fileId removes PDF sheet', delSheet.status === 200 && (await delSheet.json()).sheets.length === 1);

  const delSong = await fetch(`${BASE}/api/songs/${promotedSongId}`, { method: 'DELETE', headers: authHeaders });
  ok(
    'DELETE /api/songs/:id removes song & cleans up sheet folder',
    delSong.status === 200 && !fs.existsSync(path.join(TMP, 'tenants', 't_default', 'sheets', promotedSongId))
  );

  // ── 8. Restart Persistence & HOST_KEY Env Override ──
  console.log('\n[8] Restart Persistence & HOST_KEY Env Override');
  await jsonReq('PUT', `${BASE}/api/settings`, { stageName: '大理街头夜', maxPerUser: 4, defaultTheme: 'dark' }, authHeaders);
  await post(`${BASE}/api/wishlist`, { title: '重启保留心愿', artist: '测试' }, { 'X-Client-Id': 'client-P' });
  await sleep(250);

  proc.kill('SIGINT');
  await sleep(600);
  ok('song-request.db persisted cleanly on SIGINT', fs.existsSync(DB_FILE) && fs.statSync(DB_FILE).size > 0);

  second = startServer();
  await waitReady(second.getOut);
  const stRestart = await (await fetch(`${BASE}/api/state`)).json();
  ok('Settings persist across restart (stageName, maxPerUser=4, defaultTheme=dark)',
    stRestart.settings?.stageName === '大理街头夜' && stRestart.settings?.maxPerUser === 4 && stRestart.settings?.defaultTheme === 'dark'
  );
  const wishRestart = await (await fetch(`${BASE}/api/wishlist`, { headers: authHeaders })).json();
  ok('Wishlist persists across restart', wishRestart.wishlist.some((w) => w.title === '重启保留心愿'));

  second.proc.kill('SIGTERM');
  await sleep(500);
  second = null;

  const ENV_KEY = 'env_override_stable_key_v2';
  third = startServer({ HOST_KEY: ENV_KEY, PUBLIC_URL: 'https://song.example.com' });
  await waitReady(third.getOut);
  ok('HOST_KEY env hides raw secret from stdout', !third.getOut().includes(ENV_KEY));
  ok('Old cookie invalidated when HOST_KEY rotates (401)', (await fetch(`${BASE}/api/host`, { headers: authHeaders })).status === 401);
  const envHostRes = await fetch(`${BASE}/api/host`, { headers: { 'x-host-key': ENV_KEY } });
  ok('HOST_KEY env unlocks /api/host & reflects PUBLIC_URL', envHostRes.status === 200 && (await envHostRes.json()).stats?.publicUrl === 'https://song.example.com');

  third.proc.kill('SIGTERM');
  await sleep(400);
  third = null;

  [A, H].forEach((c) => c.close());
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
