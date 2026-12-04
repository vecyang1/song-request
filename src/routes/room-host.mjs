import crypto from 'node:crypto';
import path from 'node:path';
import { loadStarterTemplateSongs, STARTER_TEMPLATES } from '../config.mjs';
import {
  clean,
  safeId,
  shortId,
  detectImageMime,
  detectSheetType,
  parseBatchLines,
  parseCsvSongs,
  serializeSongsCsv,
} from '../core/sanitize.mjs';
import {
  positionOf,
  buildHostNowPlaying,
  buildHostState,
} from '../core/queue-engine.mjs';
import {
  json,
  readRawBody,
  readJsonBody,
  audienceOrigin,
  streamFile,
} from '../http/utils.mjs';
import { ownerTagForTenant } from './room-public.mjs';

function parseHostRoute(pathname) {
  const scopedMatch = pathname.match(/^\/api\/r\/([^/]+)(\/.*)$/);
  if (scopedMatch) {
    let slug = '';
    try { slug = decodeURIComponent(scopedMatch[1]); } catch { slug = scopedMatch[1]; }
    return { scoped: true, slug, sub: scopedMatch[2] };
  }
  if (pathname.startsWith('/api/')) {
    return { scoped: false, slug: '', sub: pathname.slice(4) };
  }
  return null;
}

function countBucket(n) {
  if (n <= 1) return '1';
  if (n <= 10) return '2_10';
  if (n <= 50) return '11_50';
  return '51_plus';
}

export function createRoomHostRoutes(ctx) {
  const { config, repos, services, sse, startedAt } = ctx;

  function resolveTenant(parsed, res) {
    const tenant = parsed.scoped
      ? repos.tenants.getBySlug(parsed.slug)
      : repos.tenants.getFeaturedRoot();
    if (!tenant) {
      json(res, 404, { code: 'tenant_not_found', error: '未找到对应舞台房间' });
      return null;
    }
    return tenant;
  }

  function buildFullHostState(tenant, req) {
    const songs = repos.repertoire.listSongs(tenant.id, { includeLyrics: false });
    const queue = repos.queue.listQueue(tenant.id);
    const wishlist = repos.repertoire.listWishlist(tenant.id);
    const counts = sse.countsForTenant(tenant.id);
    const entitlement = services.quota.getTenantEntitlement(tenant);
    const origin = req ? audienceOrigin(req, config) : config.publicUrl;
    const useRoot = tenant.isFeaturedRoot && config.rootMode === 'default_tenant';
    const roomUrl = origin
      ? (useRoot ? origin : `${origin}/r/${encodeURIComponent(tenant.slug)}`)
      : '';

    return buildHostState({
      tenant,
      songs,
      queue,
      wishlist,
      ownerTagFn: (cid) => ownerTagForTenant(tenant, cid),
      counts,
      version: config.version,
      uptimeSec: Math.floor((Date.now() - (startedAt || config.startedAt)) / 1000),
      publicUrl: roomUrl,
      rentalState: entitlement,
      quotaUsage: entitlement?.usage || null,
    });
  }

  function sendGateError(res, gate) {
    const msgMap = {
      tenant_suspended: '当前舞台已暂停服务',
      tenant_expired: '当前舞台已到期，续费或兑换激活码后可继续编辑（随时可导出曲库）',
      quota_songs_exceeded: '已达当前套餐曲目数量上限，请升级套餐',
      quota_storage_exceeded: '已达当前套餐曲谱存储上限，请清理或升级套餐',
    };
    json(res, gate.status || 402, {
      code: gate.code,
      error: msgMap[gate.code] || '当前套餐配额受限',
      limit: gate.limit,
      current: gate.current,
      limitMb: gate.limitMb,
      usedMb: gate.usedMb,
    });
  }

  return async function handleRoomHost(req, res, url) {
    const method = req.method || 'GET';
    const parsed = parseHostRoute(url.pathname);
    if (!parsed) return false;
    const { sub } = parsed;

    // ── Host Full State: GET /host ──
    if (sub === '/host' && method === 'GET') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      json(res, 200, buildFullHostState(tenant, req));
      return true;
    }

    // ── Legacy Unified Host Action: POST /host ──
    if (sub === '/host' && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const gate = services.quota.assertCanMutateRoom(tenant);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      let body;
      try { body = await readJsonBody(req, config.limits.bodyBytes); } catch {
        json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
        return true;
      }

      const action = typeof body.action === 'string' ? body.action : '';
      const id = typeof body.id === 'string' ? body.id : '';
      let handled = false;

      if (action === 'accept' || action === 'pause') {
        repos.tenants.updateSettings(tenant.id, { accepting: action === 'accept' });
        if (tenant.isFeaturedRoot && typeof ctx.setDefaultAccepting === 'function') {
          ctx.setDefaultAccepting(action === 'accept');
        }
        handled = true;
      } else if (action === 'clearDone') {
        repos.queue.clearDone(tenant.id);
        handled = true;
      } else if (action === 'clearAll') {
        repos.queue.clearAll(tenant.id);
        handled = true;
      } else if (action === 'addSong') {
        const title = clean(body.title, 60);
        if (!title) { json(res, 400, { code: 'action_failed', error: '歌名不能为空' }); return true; }
        const songGate = services.quota.assertCanAddSongs(tenant, 1);
        if (!songGate.ok) { sendGateError(res, songGate); return true; }
        repos.repertoire.createSong(tenant.id, { ...body, id: shortId('s'), title });
        handled = true;
      } else if (action === 'editSong') {
        try {
          handled = Boolean(repos.repertoire.updateSong(tenant.id, id, body));
        } catch {
          handled = false;
        }
      } else if (action === 'toggleSong') {
        const cur = repos.repertoire.getSong(tenant.id, id);
        if (cur) {
          const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : !cur.enabled;
          repos.repertoire.updateSong(tenant.id, id, { enabled: nextEnabled });
          handled = true;
        }
      } else if (action === 'removeSong') {
        const del = repos.repertoire.deleteSong(tenant.id, id);
        if (del.deleted) {
          services.storage.cleanupSongSheets(tenant.id, id);
          handled = true;
        }
      } else {
        const qRes = repos.queue.applyAction(tenant.id, id, action, { fairQueue: tenant.fairQueue });
        handled = Boolean(qRes && qRes.ok);
        if (handled && (action === 'done' || action === 'finish_next')) {
          const played = qRes.finished || qRes.item;
          if (played && played.songId) {
            services.analyticsServer?.emitServerEvent({
              tenantId: tenant.id,
              eventId: `played:${played.id}`,
              eventName: 'song_played',
              req,
              songId: played.songId,
              songTitleSnapshot: played.title,
            });
          }
        }
      }

      if (!handled) {
        json(res, 400, { code: 'action_failed', error: `操作失败：${action || '未知操作'}` });
        return true;
      }
      sse.broadcastTenant(tenant.id);
      json(res, 200, { ok: true });
      return true;
    }

    // ── Queue Controls: POST /queue/finish-next & POST /queue/:id/action ──
    if (sub === '/queue/finish-next' && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const gate = services.quota.assertCanMutateRoom(tenant);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      const outcome = repos.queue.finishNext(tenant.id, { fairQueue: tenant.fairQueue });
      if (outcome.finished && outcome.finished.songId) {
        services.analyticsServer?.emitServerEvent({
          tenantId: tenant.id,
          eventId: `played:${outcome.finished.id}`,
          eventName: 'song_played',
          req,
          songId: outcome.finished.songId,
          songTitleSnapshot: outcome.finished.title,
        });
      }
      const songs = repos.repertoire.listSongs(tenant.id, { includeLyrics: false });
      const queue = repos.queue.listQueue(tenant.id);
      const np = buildHostNowPlaying(queue, songs, (cid) => ownerTagForTenant(tenant, cid));
      sse.broadcastTenant(tenant.id);
      json(res, 200, { ok: true, nowPlaying: np });
      return true;
    }

    const queueActionMatch = sub.match(/^\/queue\/([^/]+)\/action$/);
    if (queueActionMatch && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const gate = services.quota.assertCanMutateRoom(tenant);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      let reqId = '';
      try { reqId = decodeURIComponent(queueActionMatch[1]); } catch { reqId = queueActionMatch[1]; }
      let body;
      try { body = await readJsonBody(req, config.limits.bodyBytes); } catch {
        json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
        return true;
      }
      const action = typeof body.action === 'string' ? body.action : '';
      const outcome = repos.queue.applyAction(tenant.id, reqId, action, { fairQueue: tenant.fairQueue });
      if (!outcome || !outcome.ok) {
        json(res, 400, { code: 'action_failed', error: `操作失败：${action || '未知操作'}` });
        return true;
      }
      if (action === 'done' || action === 'finish_next') {
        const played = outcome.finished || outcome.item;
        if (played && played.songId) {
          services.analyticsServer?.emitServerEvent({
            tenantId: tenant.id,
            eventId: `played:${played.id}`,
            eventName: 'song_played',
            req,
            songId: played.songId,
            songTitleSnapshot: played.title,
          });
        }
      }
      const songs = repos.repertoire.listSongs(tenant.id, { includeLyrics: false });
      const queue = repos.queue.listQueue(tenant.id);
      const np = buildHostNowPlaying(queue, songs, (cid) => ownerTagForTenant(tenant, cid));
      sse.broadcastTenant(tenant.id);
      json(res, 200, { ok: true, nowPlaying: np });
      return true;
    }

    // ── Private Guitar Sheets Streaming (ALWAYS allowed for owner/host even when expired) ──
    const sheetServeMatch = sub.match(/^\/sheets\/([^/]+)\/([^/]+)$/);
    if (sheetServeMatch && (method === 'GET' || method === 'HEAD')) {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      let songId = '';
      let fileId = '';
      try {
        songId = decodeURIComponent(sheetServeMatch[1]);
        fileId = decodeURIComponent(sheetServeMatch[2]);
      } catch {
        json(res, 400, { code: 'invalid_path', error: '非法路径' });
        return true;
      }
      if (!safeId(songId) || !safeId(fileId)) {
        json(res, 400, { code: 'invalid_path', error: '非法路径' });
        return true;
      }
      const meta = repos.repertoire.getSheet(tenant.id, songId, fileId);
      if (!meta) {
        json(res, 404, { code: 'not_found', error: '谱面文件不存在' });
        return true;
      }
      let filePath;
      try {
        filePath = services.storage.resolveSheetFilePath(tenant.id, songId, fileId, meta.ext);
      } catch {
        json(res, 403, { error: 'forbidden' });
        return true;
      }
      streamFile(req, res, filePath, meta.mime, {
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      });
      return true;
    }

    // ── Sheet Delete: DELETE /songs/:songId/sheets/:fileId ──
    const sheetDelMatch = sub.match(/^\/songs\/([^/]+)\/sheets\/([^/]+)$/);
    if (sheetDelMatch && method === 'DELETE') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const gate = services.quota.assertCanMutateRoom(tenant);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      let songId = '';
      let fileId = '';
      try {
        songId = decodeURIComponent(sheetDelMatch[1]);
        fileId = decodeURIComponent(sheetDelMatch[2]);
      } catch {
        json(res, 400, { code: 'invalid_path', error: '非法路径' });
        return true;
      }
      const song = repos.repertoire.getSong(tenant.id, songId);
      if (!song) {
        json(res, 404, { code: 'not_found', error: '曲目不存在' });
        return true;
      }
      const resDel = repos.repertoire.deleteSheet(tenant.id, songId, fileId);
      if (!resDel.deleted) {
        json(res, 404, { code: 'not_found', error: '谱面文件不存在' });
        return true;
      }
      services.storage.deleteSheetFile(tenant.id, songId, fileId, resDel.deleted.ext);
      sse.broadcastTenant(tenant.id, { hostsOnly: true });
      json(res, 200, { ok: true, sheets: resDel.sheets });
      return true;
    }

    // ── Sheet Upload: POST /songs/:songId/sheets ──
    const sheetUpMatch = sub.match(/^\/songs\/([^/]+)\/sheets$/);
    if (sheetUpMatch && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      let songId = '';
      try { songId = decodeURIComponent(sheetUpMatch[1]); } catch { songId = ''; }
      if (!safeId(songId) || !repos.repertoire.getSong(tenant.id, songId)) {
        json(res, 404, { code: 'song_not_found', error: '曲目不存在' });
        return true;
      }

      let buf;
      try {
        buf = await readRawBody(req, config.limits.sheetMaxBytes);
      } catch (err) {
        if (err && err.code === 'TOO_LARGE') {
          json(res, 413, { code: 'sheet_too_large', error: '文件超过 15MB 限制' });
          return true;
        }
        json(res, 400, { code: 'invalid_upload', error: '上传失败' });
        return true;
      }

      const detected = detectSheetType(buf);
      if (!detected) {
        json(res, 400, { code: 'sheet_invalid_format', error: '仅支持 PDF / PNG / JPEG / WebP 吉他谱文件' });
        return true;
      }

      const storageGate = services.quota.assertCanUploadSheet(tenant, buf.length);
      if (!storageGate.ok) { sendGateError(res, storageGate); return true; }

      let rawName = String(req.headers['x-file-name'] || '');
      try { rawName = decodeURIComponent(rawName); } catch { /* keep raw */ }
      const displayName = clean(path.basename(rawName || '') || ('sheet' + detected.ext), 120);
      const fileId = 'sh_' + crypto.randomBytes(6).toString('hex');

      let saved;
      try {
        saved = services.storage.saveSheetFile(tenant.id, songId, fileId, detected.ext, buf);
      } catch (err) {
        json(res, 500, { code: 'sheet_save_failed', error: err.message });
        return true;
      }

      const meta = {
        id: fileId,
        name: displayName,
        mime: detected.mime,
        ext: detected.ext,
        size: saved.size,
        uploadedAt: new Date().toISOString(),
      };
      const added = repos.repertoire.addSheet(tenant.id, songId, meta, saved.sha256);
      sse.broadcastTenant(tenant.id, { hostsOnly: true });
      services.analyticsServer?.emitServerEvent({
        tenantId: tenant.id,
        eventName: 'playlist_update',
        req,
        songId,
        props: { update_action: 'sheet_upload', count_bucket: '1' },
      });
      json(res, 201, { ok: true, sheet: added.sheet, sheets: added.sheets });
      return true;
    }

    // ── Song Export (ALWAYS allowed even when expired — zero data hostage!): GET /songs/export ──
    if (sub === '/songs/export' && method === 'GET') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const format = (url.searchParams.get('format') || 'json').toLowerCase() === 'csv' ? 'csv' : 'json';
      const fullSongs = repos.repertoire.listSongs(tenant.id, { includeLyrics: true });
      const safeFileSlug = tenant.slug.replace(/[^a-z0-9_-]/gi, '') || 'setlist';

      if (format === 'csv') {
        const csv = serializeSongsCsv(fullSongs);
        const buf = Buffer.from(csv, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Length': buf.length,
          'Content-Disposition': `attachment; filename="${safeFileSlug}-songs.csv"`,
          'Cache-Control': 'no-store',
        });
        res.end(buf);
        return true;
      }

      const payload = JSON.stringify(
        fullSongs.map((s) => ({
          title: s.title,
          artist: s.artist,
          tag: s.tag,
          keyNote: s.keyNote,
          bpm: s.bpm,
          chordProgression: s.chordProgression,
          lyrics: s.lyrics,
          externalTabUrl: s.externalTabUrl,
          enabled: s.enabled,
        })),
        null,
        2
      ) + '\n';
      const buf = Buffer.from(payload, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': buf.length,
        'Content-Disposition': `attachment; filename="${safeFileSlug}-songs.json"`,
        'Cache-Control': 'no-store',
      });
      res.end(buf);
      return true;
    }

    // ── Apply Starter Template: POST /songs/apply-template ──
    if (sub === '/songs/apply-template' && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      let body;
      try { body = await readJsonBody(req, config.limits.bodyBytes); } catch {
        json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
        return true;
      }
      const templateId = clean(String(body.templateId || ''), 40);
      const validMeta = STARTER_TEMPLATES.find((t) => t.id === templateId);
      if (!validMeta) {
        json(res, 400, { code: 'invalid_template', error: '无效的歌单模板' });
        return true;
      }
      const entries = loadStarterTemplateSongs(templateId);
      const mode = body.mode === 'replace' ? 'replace' : 'merge';
      const netAdd = mode === 'replace'
        ? Math.max(0, entries.length - repos.repertoire.countSongs(tenant.id).total)
        : entries.length;
      const gate = services.quota.assertCanAddSongs(tenant, netAdd);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      const result = repos.repertoire.importSongs(tenant.id, entries, mode);
      sse.broadcastTenant(tenant.id);
      services.analyticsServer?.emitServerEvent({
        tenantId: tenant.id,
        eventName: 'playlist_update',
        req,
        props: { update_action: 'batch_import', count_bucket: countBucket(result.added + result.updated) },
      });
      json(res, 200, { ok: true, templateId, ...result });
      return true;
    }

    // ── Song Batch Import (lines | json | csv): POST /songs/import ──
    if (sub === '/songs/import' && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      let body;
      try { body = await readJsonBody(req, config.limits.importBytes); } catch (err) {
        if (err && err.code === 'TOO_LARGE') {
          json(res, 413, { code: 'payload_too_large', error: '导入内容超过 2MB 限制' });
          return true;
        }
        json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
        return true;
      }

      const mode = body.mode === 'replace' ? 'replace' : 'merge';
      const fmt = clean(String(body.format || 'auto'), 16).toLowerCase();
      let entries = [];

      if (Array.isArray(body.songs)) {
        entries = body.songs;
      } else if (fmt === 'csv' || typeof body.csv === 'string') {
        entries = parseCsvSongs(typeof body.csv === 'string' ? body.csv : (body.text || ''));
      } else if (typeof body.text === 'string') {
        const trimmed = body.text.trim();
        if (fmt === 'json' || trimmed.startsWith('[')) {
          try {
            const parsedJson = JSON.parse(trimmed);
            if (Array.isArray(parsedJson)) entries = parsedJson;
          } catch {
            entries = [];
          }
        } else {
          // Auto-detect CSV header line vs pipe-delimited text
          const firstLine = trimmed.split(/\r?\n/)[0] || '';
          if (firstLine.includes(',') && !firstLine.includes('|') && /(title|song|歌名|曲名)/i.test(firstLine)) {
            entries = parseCsvSongs(trimmed);
          } else {
            entries = parseBatchLines(trimmed);
          }
        }
      }

      if (!entries.length) {
        json(res, 400, { code: 'import_empty', error: '未解析到有效曲目' });
        return true;
      }

      // Compute exact projected count before committing
      const currentSongs = repos.repertoire.listSongs(tenant.id, { includeLyrics: false });
      let netNew = 0;
      if (mode === 'replace') {
        const seen = new Set();
        for (const e of entries) {
          if (!e || typeof e.title !== 'string' || !e.title.trim()) continue;
          seen.add(`${e.title.trim().toLowerCase()}::${String(e.artist || '').trim().toLowerCase()}`);
        }
        netNew = Math.max(0, seen.size - currentSongs.length);
      } else {
        const existingKeys = new Set(currentSongs.map((s) => `${s.title.toLowerCase()}::${(s.artist || '').toLowerCase()}`));
        for (const e of entries) {
          if (!e || typeof e.title !== 'string' || !e.title.trim()) continue;
          const k = `${e.title.trim().toLowerCase()}::${String(e.artist || '').trim().toLowerCase()}`;
          if (!existingKeys.has(k)) {
            existingKeys.add(k);
            netNew += 1;
          }
        }
      }

      const gate = services.quota.assertCanAddSongs(tenant, netNew);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      const result = repos.repertoire.importSongs(tenant.id, entries, mode);
      sse.broadcastTenant(tenant.id);
      services.analyticsServer?.emitServerEvent({
        tenantId: tenant.id,
        eventName: 'playlist_update',
        req,
        props: { update_action: 'batch_import', count_bucket: countBucket(result.added + result.updated) },
      });
      json(res, 200, { ok: true, ...result });
      return true;
    }

    // ── Song Collection: GET /songs & POST /songs ──
    if (sub === '/songs' && method === 'GET') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      json(res, 200, { songs: repos.repertoire.listSongs(tenant.id, { includeLyrics: false }) });
      return true;
    }

    if (sub === '/songs' && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      let body;
      try { body = await readJsonBody(req, config.limits.bodyBytes); } catch {
        json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
        return true;
      }
      const title = clean(body.title, 60);
      if (!title) {
        json(res, 400, { code: 'title_required', error: '歌名不能为空' });
        return true;
      }
      const gate = services.quota.assertCanAddSongs(tenant, 1);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      const song = repos.repertoire.createSong(tenant.id, { ...body, id: shortId('s'), title });
      sse.broadcastTenant(tenant.id);
      services.analyticsServer?.emitServerEvent({
        tenantId: tenant.id,
        eventName: 'playlist_update',
        req,
        songId: song.id,
        props: { update_action: 'add', count_bucket: '1' },
      });
      json(res, 201, { ok: true, song });
      return true;
    }

    // ── Single Song CRUD: GET / PATCH / PUT / DELETE /songs/:id ──
    const songIdMatch = sub.match(/^\/songs\/([^/]+)$/);
    if (songIdMatch && (method === 'GET' || method === 'PATCH' || method === 'PUT' || method === 'DELETE')) {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      let songId = '';
      try { songId = decodeURIComponent(songIdMatch[1]); } catch { songId = songIdMatch[1]; }

      if (method === 'GET') {
        const song = repos.repertoire.getSong(tenant.id, songId);
        if (!song) { json(res, 404, { code: 'song_not_found', error: '曲目不存在' }); return true; }
        json(res, 200, { song });
        return true;
      }

      const gate = services.quota.assertCanMutateRoom(tenant);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      if (method === 'DELETE') {
        const del = repos.repertoire.deleteSong(tenant.id, songId);
        if (!del.deleted) { json(res, 404, { code: 'song_not_found', error: '曲目不存在' }); return true; }
        services.storage.cleanupSongSheets(tenant.id, songId);
        sse.broadcastTenant(tenant.id);
        services.analyticsServer?.emitServerEvent({
          tenantId: tenant.id,
          eventName: 'playlist_update',
          req,
          songId,
          props: { update_action: 'delete', count_bucket: '1' },
        });
        json(res, 200, { ok: true });
        return true;
      }

      let body;
      try { body = await readJsonBody(req, config.limits.bodyBytes); } catch {
        json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
        return true;
      }
      let updated;
      try {
        updated = repos.repertoire.updateSong(tenant.id, songId, body);
      } catch (err) {
        if (err && err.code === 'title_required') {
          json(res, 400, { code: 'title_required', error: '歌名不能为空' });
          return true;
        }
        throw err;
      }
      if (!updated) {
        json(res, 404, { code: 'song_not_found', error: '曲目不存在' });
        return true;
      }
      sse.broadcastTenant(tenant.id);
      const isToggleOnly = Object.keys(body).length === 1 && typeof body.enabled === 'boolean';
      services.analyticsServer?.emitServerEvent({
        tenantId: tenant.id,
        eventName: 'playlist_update',
        req,
        songId,
        props: { update_action: isToggleOnly ? 'toggle' : 'edit', count_bucket: '1' },
      });
      json(res, 200, { ok: true, song: updated });
      return true;
    }

    // ── Host Wishlist Management ──
    if (sub === '/wishlist' && method === 'GET') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      json(res, 200, { wishlist: repos.repertoire.listWishlist(tenant.id) });
      return true;
    }

    const wishPromoteMatch = sub.match(/^\/wishlist\/([^/]+)\/promote$/);
    if (wishPromoteMatch && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const gate = services.quota.assertCanAddSongs(tenant, 1);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      let wishId = '';
      try { wishId = decodeURIComponent(wishPromoteMatch[1]); } catch { wishId = wishPromoteMatch[1]; }
      let body = {};
      try { body = await readJsonBody(req, config.limits.bodyBytes); } catch { body = {}; }
      const promo = repos.repertoire.promoteWish(tenant.id, wishId, body);
      if (!promo) {
        json(res, 404, { code: 'not_found', error: '心愿记录不存在' });
        return true;
      }
      sse.broadcastTenant(tenant.id);
      json(res, 200, { ok: true, song: promo.song, wish: promo.wish });
      return true;
    }

    const wishIdMatch = sub.match(/^\/wishlist\/([^/]+)$/);
    if (wishIdMatch && (method === 'PATCH' || method === 'DELETE')) {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const gate = services.quota.assertCanMutateRoom(tenant);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      let wishId = '';
      try { wishId = decodeURIComponent(wishIdMatch[1]); } catch { wishId = wishIdMatch[1]; }
      if (method === 'DELETE') {
        const removed = repos.repertoire.deleteWish(tenant.id, wishId);
        if (!removed) { json(res, 404, { code: 'not_found', error: '心愿记录不存在' }); return true; }
        sse.broadcastTenant(tenant.id, { hostsOnly: true });
        json(res, 200, { ok: true });
        return true;
      }
      let body;
      try { body = await readJsonBody(req, config.limits.bodyBytes); } catch {
        json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
        return true;
      }
      const updated = repos.repertoire.updateWishStatus(tenant.id, wishId, body.status);
      if (!updated) {
        json(res, 400, { code: 'action_failed', error: '无效状态或心愿不存在' });
        return true;
      }
      sse.broadcastTenant(tenant.id, { hostsOnly: true });
      json(res, 200, { ok: true, wish: updated });
      return true;
    }

    // ── Stage Settings: GET / PUT / PATCH / POST /settings ──
    if (sub === '/settings' && method === 'GET') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const ent = services.quota.getTenantEntitlement(tenant);
      json(res, 200, {
        stageName: tenant.stageName,
        tipPrompt: tenant.tipPrompt,
        tipLinks: tenant.tipLinks,
        maxPerUser: tenant.maxPerUser,
        maxPending: tenant.maxPerUser,
        fairQueue: tenant.fairQueue,
        defaultTheme: tenant.defaultTheme,
        locale: tenant.locale,
        timezone: tenant.timezone,
        accepting: tenant.accepting,
        rental: ent,
      });
      return true;
    }

    if (sub === '/settings' && (method === 'PUT' || method === 'PATCH' || method === 'POST')) {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const gate = services.quota.assertCanMutateRoom(tenant);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      let body;
      try { body = await readJsonBody(req, config.limits.bodyBytes); } catch {
        json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
        return true;
      }
      const updated = repos.tenants.updateSettings(tenant.id, body);
      if (updated.isFeaturedRoot && typeof body.accepting === 'boolean' && typeof ctx.setDefaultAccepting === 'function') {
        ctx.setDefaultAccepting(body.accepting);
      }
      sse.broadcastTenant(tenant.id);
      json(res, 200, {
        ok: true,
        settings: {
          stageName: updated.stageName,
          tipPrompt: updated.tipPrompt,
          tipLinks: updated.tipLinks,
          maxPerUser: updated.maxPerUser,
          maxPending: updated.maxPerUser,
          fairQueue: updated.fairQueue,
          defaultTheme: updated.defaultTheme,
          locale: updated.locale,
          timezone: updated.timezone,
          accepting: updated.accepting,
        },
      });
      return true;
    }

    // ── Tip QR Upload / Delete: POST / DELETE /tip ──
    if (sub === '/tip' && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const gate = services.quota.assertCanMutateRoom(tenant);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      let imgBuf = null;
      try {
        if (contentType.includes('application/json')) {
          const body = await readJsonBody(req, config.limits.tipJsonBytes);
          const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl.trim() : '';
          const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
          if (!match) {
            json(res, 400, { code: 'tip_invalid_format', error: '仅支持 PNG / JPEG / WebP 图片' });
            return true;
          }
          imgBuf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
        } else {
          imgBuf = await readRawBody(req, config.limits.tipMaxBytes);
        }
      } catch (err) {
        if (err && err.code === 'TOO_LARGE') {
          json(res, 413, { code: 'tip_too_large', error: '图片超过 2MB 限制' });
          return true;
        }
        json(res, 400, { code: 'invalid_json', error: '上传格式不正确' });
        return true;
      }

      if (!imgBuf || imgBuf.length === 0) {
        json(res, 400, { code: 'tip_invalid_format', error: '未收到图片内容' });
        return true;
      }
      if (imgBuf.length > config.limits.tipMaxBytes) {
        json(res, 413, { code: 'tip_too_large', error: '图片超过 2MB 限制' });
        return true;
      }
      const mime = detectImageMime(imgBuf);
      if (!mime) {
        json(res, 400, { code: 'tip_invalid_format', error: '仅支持 PNG / JPEG / WebP 图片' });
        return true;
      }

      const meta = services.storage.saveTipImage(tenant.id, imgBuf, mime);
      repos.tenants.updateTipMeta(tenant.id, meta);
      sse.broadcastTenant(tenant.id);
      json(res, 200, { ok: true, hasTip: true, mime: meta.mime, size: meta.size, updatedAt: meta.updatedAt });
      return true;
    }

    if (sub === '/tip' && method === 'DELETE') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const gate = services.quota.assertCanMutateRoom(tenant);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      services.storage.deleteTipImage(tenant.id);
      repos.tenants.updateTipMeta(tenant.id, { hasTipQr: false, mime: 'image/png', updatedAt: null });
      sse.broadcastTenant(tenant.id);
      json(res, 200, { ok: true, hasTip: false });
      return true;
    }

    // ── Simulated Test Request: POST /test-request ──
    if (sub === '/test-request' && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!(await services.auth.requireTenantHost(req, res, tenant, { url }))) return true;
      const gate = services.quota.assertCanMutateRoom(tenant);
      if (!gate.ok) { sendGateError(res, gate); return true; }

      let body = {};
      try { body = await readJsonBody(req, config.limits.bodyBytes); } catch { body = {}; }
      const songs = repos.repertoire.listSongs(tenant.id, { includeLyrics: false });
      const targetSong = (body.songId && songs.find((s) => s.id === body.songId)) ||
        songs.find((s) => s.enabled !== false) ||
        songs[0];
      if (!targetSong) {
        json(res, 400, { code: 'song_not_found', error: '歌单为空' });
        return true;
      }
      const simClientId = 'host_sim_' + shortId('t');
      const item = repos.queue.enqueue(tenant.id, {
        songId: targetSong.id,
        title: targetSong.title,
        artist: targetSong.artist,
        keyNote: targetSong.keyNote || '',
        nickname: clean(body.nickname || '', 20) || '现场测试',
        message: clean(body.message || '', 60) || '模拟点歌测试',
        clientId: simClientId,
        ownerTag: ownerTagForTenant(tenant, simClientId),
      });
      const updatedQueue = repos.queue.listQueue(tenant.id);
      sse.broadcastTenant(tenant.id);
      json(res, 200, {
        ok: true,
        id: item.id,
        title: item.title,
        position: positionOf(updatedQueue, item.id, { fairQueue: tenant.fairQueue }),
      });
      return true;
    }

    // ── Rotate Room Stage Key: POST /stage-key/rotate ──
    if (sub === '/stage-key/rotate' && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      const authInfo = await services.auth.requireTenantHost(req, res, tenant, { url });
      if (!authInfo) return true;
      const rotated = repos.tenants.rotateStageKey(tenant.id);
      repos.billing.recordAudit({
        actorUserId: authInfo.user?.id || null,
        tenantId: tenant.id,
        action: 'stage_key_rotated',
        targetType: 'tenant',
        targetId: tenant.id,
      });
      json(res, 200, { ok: true, stageKey: rotated.plainStageKey });
      return true;
    }

    return false;
  };
}
