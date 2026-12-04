import path from 'node:path';
import { PUBLIC_DIR, VERSIONED_ASSETS } from '../config.mjs';
import { clean } from '../core/sanitize.mjs';
import {
  json,
  streamFile,
  serveHtmlPage,
  appendSetCookie,
} from '../http/utils.mjs';

function renderRoomNotFoundHtml(slug) {
  const safeSlug = String(slug || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Room Not Found</title>
<script src="/theme.js"></script>
<link rel="stylesheet" href="/tokens.css">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<main class="wrap" style="padding-top:48px;text-align:center;">
  <section class="card" style="padding:32px 20px;">
    <h1 class="brand-title" style="margin-bottom:12px;">Stage Not Found</h1>
    <p class="item-sub" style="margin-bottom:20px;">/${safeSlug} is not active or does not exist.</p>
    <div class="btn-row" style="justify-content:center;">
      <a class="btn btn-primary" href="/start">Create Your Stage</a>
      <a class="btn btn-ghost" href="/">Back Home</a>
    </div>
  </section>
</main>
</body>
</html>`;
}

export function createStaticRoutes(ctx) {
  const { config, repos, services } = ctx;

  function resolveAnalyticsMeta(surface, tenant) {
    if (!services.analyticsServer || typeof services.analyticsServer.buildAnalyticsMeta !== 'function') {
      return null;
    }
    const raw = services.analyticsServer.buildAnalyticsMeta({ surface, tenant });
    if (!raw) return null;
    if (typeof raw === 'string') {
      try { return JSON.parse(raw); } catch { return null; }
    }
    return raw;
  }

  function applyAttributionHeaders(req, res, url, headers) {
    if (!services.analyticsServer || typeof services.analyticsServer.attachAttributionCookies !== 'function') {
      return headers;
    }
    const policy = typeof services.analyticsServer.evaluateConsentPolicy === 'function'
      ? services.analyticsServer.evaluateConsentPolicy(req)
      : null;
    const out = services.analyticsServer.attachAttributionCookies(req, res, url, policy);
    const list = Array.isArray(out)
      ? out
      : (out && Array.isArray(out.setCookies) ? out.setCookies : (typeof out === 'string' && out ? [out] : []));
    if (list.length > 0) {
      try { res.removeHeader('Set-Cookie'); } catch { /* ignore */ }
      for (const c of list) appendSetCookie(headers, c);
    }
    return headers;
  }

  function maybeUpgradeStageKeyCookie(req, res, url, tenant, headers) {
    const magic = clean(url.searchParams.get('host') || '', 128);
    if (!magic || !tenant) return headers;
    if (repos.tenants.verifyStageKey(tenant, magic) && services.auth?.buildRoomSessionCookie) {
      appendSetCookie(headers, services.auth.buildRoomSessionCookie(req, tenant));
    }
    return headers;
  }

  return async function handleStatic(req, res, url) {
    const method = req.method || 'GET';
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) return false;
    if (method !== 'GET' && method !== 'HEAD') {
      json(res, 405, { error: 'method not allowed' });
      return true;
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
      res.end();
      return true;
    }

    // ── 1. Root Path `/` ──
    if (pathname === '/') {
      if (config.rootMode === 'landing') {
        const headers = { 'X-Robots-Tag': 'index, follow' };
        applyAttributionHeaders(req, res, url, headers);
        serveHtmlPage(req, res, path.join(PUBLIC_DIR, 'start.html'), {
          version: config.version,
          analyticsMeta: resolveAnalyticsMeta('marketing', null),
          extraHeaders: headers,
        });
        return true;
      }
      const rootTenant = repos.tenants.getFeaturedRoot();
      const headers = { 'X-Robots-Tag': 'noindex, nofollow' };
      applyAttributionHeaders(req, res, url, headers);
      serveHtmlPage(req, res, path.join(PUBLIC_DIR, 'index.html'), {
        version: config.version,
        roomSlug: rootTenant ? rootTenant.slug : config.defaultTenantSlug,
        roomBaseMode: 'default',
        analyticsMeta: resolveAnalyticsMeta('room', rootTenant),
        extraHeaders: headers,
      });
      return true;
    }

    // ── 2. Legacy Default Host Console `/host` & `/admin` (NEVER analytics!) ──
    if (pathname === '/host' || pathname === '/admin') {
      const rootTenant = repos.tenants.getFeaturedRoot();
      const headers = { 'X-Robots-Tag': 'noindex, nofollow, noarchive' };
      maybeUpgradeStageKeyCookie(req, res, url, rootTenant, headers);
      serveHtmlPage(req, res, path.join(PUBLIC_DIR, 'host.html'), {
        version: config.version,
        roomSlug: rootTenant ? rootTenant.slug : config.defaultTenantSlug,
        roomBaseMode: 'default',
        analyticsMeta: null,
        extraHeaders: headers,
      });
      return true;
    }

    // ── 3. Scoped Tenant Host Console `/r/:slug/host` (NEVER analytics!) ──
    const roomHostMatch = pathname.match(/^\/r\/([^/]+)\/host\/?$/);
    if (roomHostMatch) {
      let slug = '';
      try { slug = decodeURIComponent(roomHostMatch[1]); } catch { slug = roomHostMatch[1]; }
      const tenant = repos.tenants.getBySlug(slug);
      if (!tenant) {
        const html = renderRoomNotFoundHtml(slug);
        res.writeHead(404, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
          'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex, nofollow, noarchive',
        });
        res.end(method === 'HEAD' ? undefined : html);
        return true;
      }
      const headers = { 'X-Robots-Tag': 'noindex, nofollow, noarchive' };
      maybeUpgradeStageKeyCookie(req, res, url, tenant, headers);
      serveHtmlPage(req, res, path.join(PUBLIC_DIR, 'host.html'), {
        version: config.version,
        roomSlug: tenant.slug,
        roomBaseMode: 'scoped',
        analyticsMeta: null,
        extraHeaders: headers,
      });
      return true;
    }

    // ── 4. Scoped Tenant Audience Board `/r/:slug` ──
    const roomAudMatch = pathname.match(/^\/r\/([^/]+)\/?$/);
    if (roomAudMatch) {
      let slug = '';
      try { slug = decodeURIComponent(roomAudMatch[1]); } catch { slug = roomAudMatch[1]; }
      const tenant = repos.tenants.getBySlug(slug);
      if (!tenant) {
        const html = renderRoomNotFoundHtml(slug);
        res.writeHead(404, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
          'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        });
        res.end(method === 'HEAD' ? undefined : html);
        return true;
      }
      const headers = { 'X-Robots-Tag': 'noindex, nofollow' };
      applyAttributionHeaders(req, res, url, headers);
      serveHtmlPage(req, res, path.join(PUBLIC_DIR, 'index.html'), {
        version: config.version,
        roomSlug: tenant.slug,
        roomBaseMode: 'scoped',
        analyticsMeta: resolveAnalyticsMeta('room', tenant),
        extraHeaders: headers,
      });
      return true;
    }

    // ── 5. Public Platform Marketing & Privacy Pages ──
    if (pathname === '/start' || pathname === '/pricing') {
      const headers = { 'X-Robots-Tag': 'index, follow' };
      applyAttributionHeaders(req, res, url, headers);
      serveHtmlPage(req, res, path.join(PUBLIC_DIR, 'start.html'), {
        version: config.version,
        analyticsMeta: resolveAnalyticsMeta('marketing', null),
        extraHeaders: headers,
      });
      return true;
    }

    if (pathname === '/privacy') {
      const headers = { 'X-Robots-Tag': 'index, follow' };
      applyAttributionHeaders(req, res, url, headers);
      serveHtmlPage(req, res, path.join(PUBLIC_DIR, 'privacy.html'), {
        version: config.version,
        analyticsMeta: resolveAnalyticsMeta('privacy', null),
        extraHeaders: headers,
      });
      return true;
    }

    // ── 6. Private Auth, Singer Portal & Super-Admin Pages (ZERO analytics!) ──
    if (pathname === '/login' || pathname === '/register') {
      serveHtmlPage(req, res, path.join(PUBLIC_DIR, 'auth.html'), {
        version: config.version,
        analyticsMeta: null,
        extraHeaders: { 'X-Robots-Tag': 'noindex, nofollow, noarchive' },
      });
      return true;
    }

    if (pathname === '/app') {
      serveHtmlPage(req, res, path.join(PUBLIC_DIR, 'portal.html'), {
        version: config.version,
        analyticsMeta: null,
        extraHeaders: { 'X-Robots-Tag': 'noindex, nofollow, noarchive' },
      });
      return true;
    }

    if (pathname === '/platform') {
      serveHtmlPage(req, res, path.join(PUBLIC_DIR, 'platform.html'), {
        version: config.version,
        analyticsMeta: null,
        extraHeaders: { 'X-Robots-Tag': 'noindex, nofollow, noarchive' },
      });
      return true;
    }

    // ── 7. Static Files under `public/` & `/vendor/pdfjs/*` ──
    const normalized = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
    const target = path.resolve(PUBLIC_DIR, '.' + path.sep + normalized.replace(/^[/\\]+/, ''));
    if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) {
      json(res, 403, { error: 'forbidden' });
      return true;
    }

    if (target.endsWith('.html')) {
      const base = path.basename(target);
      const isPrivateHtml = ['host.html', 'auth.html', 'portal.html', 'platform.html'].includes(base);
      const headers = { 'X-Robots-Tag': isPrivateHtml ? 'noindex, nofollow, noarchive' : 'noindex, nofollow' };
      serveHtmlPage(req, res, target, {
        version: config.version,
        analyticsMeta: isPrivateHtml ? null : resolveAnalyticsMeta(base === 'start.html' ? 'marketing' : (base === 'privacy.html' ? 'privacy' : 'room'), null),
        extraHeaders: headers,
      });
      return true;
    }

    const extraHeaders = {};
    if (pathname.startsWith('/vendor/')) {
      extraHeaders['Cache-Control'] = 'public, max-age=86400';
    } else if (pathname.startsWith('/assets/')) {
      extraHeaders['Cache-Control'] = url.searchParams.has('v')
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=604800';
    } else if (VERSIONED_ASSETS.has(pathname)) {
      extraHeaders['Cache-Control'] = url.searchParams.has('v')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache';
    }

    streamFile(req, res, target, null, extraHeaders);
    return true;
  };
}
