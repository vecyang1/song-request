import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { clean, timingSafeMatch } from '../core/sanitize.mjs';
import {
  orderedWaitingItems,
  positionOf,
  buildSharedAudienceSnapshot,
  personalizeAudienceState,
} from '../core/queue-engine.mjs';
import {
  json,
  readJsonBody,
  extractClientId,
  audienceOrigin,
  streamFile,
  createSlidingRateLimiter,
} from '../http/utils.mjs';

export function ownerTagForTenant(tenant, clientId) {
  if (!tenant || !clientId) return '';
  return crypto
    .createHmac('sha256', String(tenant.secretSalt || tenant.id))
    .update('client:' + String(clientId))
    .digest('hex')
    .slice(0, 10);
}

function queueDepthBucket(n) {
  if (n <= 0) return '0';
  if (n <= 5) return '1_5';
  if (n <= 15) return '6_15';
  return '16_plus';
}

function waitMinBucket(createdAt, now = Date.now()) {
  const mins = Math.max(0, (now - (Number(createdAt) || now)) / 60000);
  if (mins < 5) return 'lt_5';
  if (mins < 15) return '5_15';
  if (mins < 30) return '15_30';
  return '30_plus';
}

function parsePublicRoute(pathname) {
  if (pathname === '/tip.png') {
    return { scoped: false, slug: '', sub: '/tip.img' };
  }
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

export function createRoomPublicRoutes(ctx) {
  const { config, repos, services, sse } = ctx;
  const wishlistLimiter = createSlidingRateLimiter({ windowMs: 10 * 60 * 1000, max: 12 });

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

  function buildAudienceStateFor(tenant, clientId) {
    const songs = repos.repertoire.listPublicSongs(tenant.id);
    const queue = repos.queue.listQueue(tenant.id);
    const rentalState = services.quota.getTenantEntitlement(tenant);
    const tagFn = (cid) => ownerTagForTenant(tenant, cid);
    const snap = buildSharedAudienceSnapshot({ tenant, songs, queue, ownerTagFn: tagFn, rentalState });
    return personalizeAudienceState(snap, clientId, tagFn);
  }

  return async function handleRoomPublic(req, res, url) {
    const method = req.method || 'GET';
    const parsed = parsePublicRoute(url.pathname);
    if (!parsed) return false;
    const { sub } = parsed;

    // ── Tip QR Image ──
    if ((sub === '/tip.img' || sub === '/tip.png') && (method === 'GET' || method === 'HEAD')) {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      if (!tenant.hasTipQr) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found');
        return true;
      }
      const target = services.storage.tipFilePath(tenant.id);
      streamFile(req, res, target, tenant.tipQrMime || 'image/png', {
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      });
      return true;
    }

    // ── Audience Identity Helper: GET /me ──
    if (sub === '/me' && method === 'GET') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      const cid = extractClientId(req, url, null);
      json(res, 200, {
        ownerTag: ownerTagForTenant(tenant, cid),
        activeCount: repos.queue.activeCountForClient(tenant.id, cid),
        maxPerUser: tenant.maxPerUser,
      });
      return true;
    }

    // ── Public Audience State Snapshot: GET /state ──
    if (sub === '/state' && method === 'GET') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      const cid = extractClientId(req, url, null);
      json(res, 200, buildAudienceStateFor(tenant, cid));
      return true;
    }

    // ── Live SSE Stream: GET /events ──
    if (sub === '/events' && method === 'GET') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      const wantsHost = url.searchParams.has('host');
      let isHost = false;
      if (wantsHost) {
        const authRes = await services.auth.resolveRoomAuth(req, tenant, { url });
        if (!authRes.authenticated) {
          json(res, authRes.status || 401, { code: 'invalid_key', error: '主持人密钥不正确' });
          return true;
        }
        isHost = true;
      }
      sse.attachClient({
        tenantId: tenant.id,
        req,
        res,
        host: isHost,
        clientId: extractClientId(req, url, null),
      });
      return true;
    }

    // ── Audience Song Request: POST /request ──
    if (sub === '/request' && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      let body;
      try {
        body = await readJsonBody(req, config.limits.bodyBytes);
      } catch {
        json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
        return true;
      }

      const gate = services.quota.assertCanAcceptRequests(tenant);
      if (!gate.ok) {
        const msgMap = {
          tenant_suspended: '当前舞台已暂停服务',
          tenant_expired: '当前舞台已到期，暂不接收新点歌',
          paused: '现在暂停点歌，等开放后再试',
        };
        json(res, gate.status, { code: gate.code, error: msgMap[gate.code] || '暂无法点歌' });
        return true;
      }

      const clientId = extractClientId(req, url, body);
      if (!clientId) {
        json(res, 400, { code: 'missing_client_id', error: '缺少客户端标识，请刷新重试' });
        return true;
      }

      const song = repos.repertoire.getEnabledSong(tenant.id, String(body.songId || ''));
      if (!song) {
        json(res, 404, { code: 'song_not_found', error: '这首歌不在今日歌单中' });
        return true;
      }

      const mine = repos.queue.activeItemsForClient(tenant.id, clientId);
      if (mine.some((r) => r.songId === song.id)) {
        json(res, 409, { code: 'already_requested', error: `《${song.title}》已经点过了` });
        return true;
      }

      const limit = tenant.maxPerUser || config.defaultMaxPerUser;
      if (mine.length >= limit) {
        json(res, 409, { error: 'USER_QUEUE_LIMIT', code: 'USER_QUEUE_LIMIT', limit });
        return true;
      }

      const allQueue = repos.queue.listQueue(tenant.id);
      const waitingNow = orderedWaitingItems(allQueue, { fairQueue: tenant.fairQueue }).length;
      const maxWaiting = gate.entitlement?.usage?.maxWaiting || tenant.maxWaiting || config.defaultMaxWaiting;
      if (waitingNow >= maxWaiting) {
        json(res, 429, { code: 'queue_full', error: '队列已满，稍后再试' });
        return true;
      }

      const nickname = clean(body.requester || body.nickname || '', 20) || '现场观众';
      const message = clean(body.note || body.message || '', 60);
      const ownerTag = ownerTagForTenant(tenant, clientId);

      const item = repos.queue.enqueue(tenant.id, {
        songId: song.id,
        title: song.title,
        artist: song.artist,
        keyNote: song.keyNote || '',
        nickname,
        message,
        clientId,
        ownerTag,
      });

      const updatedQueue = repos.queue.listQueue(tenant.id);
      const pos = positionOf(updatedQueue, item.id, { fairQueue: tenant.fairQueue });
      sse.broadcastTenant(tenant.id);

      const eventId = `req:${item.id}`;
      services.analyticsServer?.emitServerEvent({
        tenantId: tenant.id,
        eventId,
        eventName: 'song_request_submit',
        req,
        songId: song.id,
        songTitleSnapshot: song.title,
        gaClientState: clean(String(body.gaClientState || body.ga_client_state || ''), 24),
        props: {
          song_tag: song.tag || 'other',
          queue_depth_bucket: queueDepthBucket(waitingNow),
          has_dedication: Boolean(message),
          ui_locale: clean(String(body.locale || tenant.locale || 'zh'), 8),
        },
      });

      json(res, 200, {
        ok: true,
        id: item.id,
        eventId,
        position: pos,
        ownerTag,
      });
      return true;
    }

    // ── Audience Self-Cancel: DELETE /request/:id ──
    const reqDelMatch = sub.match(/^\/request\/([^/]+)$/);
    if (reqDelMatch && method === 'DELETE') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      let reqId = '';
      try { reqId = decodeURIComponent(reqDelMatch[1]); } catch { reqId = reqDelMatch[1]; }
      const clientId = extractClientId(req, url, null);
      const outcome = repos.queue.selfCancel(tenant.id, reqId, clientId);
      if (!outcome.ok) {
        const msgMap = {
          forbidden: '只能撤回自己点的歌',
          not_found: '点歌记录不存在',
          cannot_cancel_playing: '已开唱或已结束，无法撤回',
        };
        json(res, outcome.status, { code: outcome.code, error: msgMap[outcome.code] || '撤回失败' });
        return true;
      }

      sse.broadcastTenant(tenant.id);
      services.analyticsServer?.emitServerEvent({
        tenantId: tenant.id,
        eventId: `cancel:${reqId}`,
        eventName: 'song_request_cancel',
        req,
        songId: outcome.item?.songId || null,
        songTitleSnapshot: outcome.item?.title || '',
        props: {
          wait_min_bucket: waitMinBucket(outcome.item?.createdAt),
        },
      });

      json(res, 200, { ok: true, id: reqId });
      return true;
    }

    // ── Public Custom Song Wishlist Submit: POST /wishlist ──
    if (sub === '/wishlist' && method === 'POST') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      let body;
      try {
        body = await readJsonBody(req, config.limits.bodyBytes);
      } catch {
        json(res, 400, { code: 'invalid_json', error: '请求格式不正确' });
        return true;
      }

      const ent = services.quota.getTenantEntitlement(tenant);
      if (ent && ent.effectiveStatus === 'suspended') {
        json(res, 403, { code: 'tenant_suspended', error: '当前舞台已暂停服务' });
        return true;
      }
      if (ent && !ent.canAcceptRequests) {
        json(res, 402, { code: 'tenant_expired', error: '当前舞台已到期' });
        return true;
      }

      const title = clean(body.title || '', 60);
      if (!title) {
        json(res, 400, { code: 'title_required', error: '歌名不能为空' });
        return true;
      }
      const artist = clean(body.artist || '', 40);
      const requester = clean(body.requester || body.nickname || '', 20) || '现场观众';
      const note = clean(body.note || body.message || '', 80);
      const clientId = extractClientId(req, url, body) || String(req.socket?.remoteAddress || 'anon');
      const voterTag = ownerTagForTenant(tenant, clientId);

      const rate = wishlistLimiter.check(`${tenant.id}:${voterTag}`);
      if (!rate.allowed) {
        json(res, 429, { code: 'rate_limited', error: '提交太频繁，稍后再试' });
        return true;
      }

      const result = repos.repertoire.submitWish(tenant.id, { title, artist, requester, note, voterTag });
      sse.broadcastTenant(tenant.id, { hostsOnly: true });

      const eventId = `wish:${result.wish.id}:${result.wish.votes}`;
      services.analyticsServer?.emitServerEvent({
        tenantId: tenant.id,
        eventId,
        eventName: 'wishlist_submit',
        req,
        gaClientState: clean(String(body.gaClientState || body.ga_client_state || ''), 24),
        props: {
          is_new_wish: Boolean(result.isNew),
          ui_locale: clean(String(body.locale || tenant.locale || 'zh'), 8),
        },
      });

      json(res, 200, {
        ok: true,
        id: result.wish.id,
        eventId,
        votes: result.wish.votes,
        alreadyVoted: result.alreadyVoted,
      });
      return true;
    }

    // ── QR Generation: GET /qr ──
    if (sub === '/qr' && method === 'GET') {
      const tenant = resolveTenant(parsed, res);
      if (!tenant) return true;
      const isHostQr = url.searchParams.get('to') === 'host';
      if (isHostQr) {
        const okHost = await services.auth.requireTenantHost(req, res, tenant, { url });
        if (!okHost) return true;
      }

      const origin = audienceOrigin(req, config);
      const useRootPath = tenant.isFeaturedRoot && config.rootMode === 'default_tenant' && !parsed.scoped;
      let target;
      if (isHostQr) {
        const stageKey = repos.tenants.getPlainStageKey(tenant);
        const hostPath = useRootPath
          ? `/host?host=${encodeURIComponent(stageKey)}`
          : `/r/${encodeURIComponent(tenant.slug)}/host?host=${encodeURIComponent(stageKey)}`;
        target = `${origin}${hostPath}`;
      } else {
        const audPath = useRootPath
          ? '/?src=qr'
          : `/r/${encodeURIComponent(tenant.slug)}?src=qr`;
        target = `${origin}${audPath}`;
      }

      // Only emit qr_export analytics for audience QR when explicitly tracked (never log host secret QR!)
      if (!isHostQr && url.searchParams.get('track') === '1') {
        const fmt = url.searchParams.get('export_format') === 'copy_url' ? 'copy_url' : 'png';
        services.analyticsServer?.emitServerEvent({
          tenantId: tenant.id,
          eventName: 'qr_export',
          req,
          props: { export_format: fmt, qr_target: 'audience' },
        });
      }

      try {
        const dataUrl = await QRCode.toDataURL(target, {
          errorCorrectionLevel: 'M',
          margin: 2,
          width: 520,
          color: { dark: '#111111', light: '#ffffff' },
        });
        json(res, 200, { url: target, dataUrl });
      } catch (err) {
        json(res, 500, { url: target, dataUrl: null, error: err.message });
      }
      return true;
    }

    return false;
  };
}
