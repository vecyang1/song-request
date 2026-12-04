import { createHealthRoutes } from './health.mjs';
import { createBillingWebhookRoutes } from './billing-webhooks.mjs';
import { createAuthRoutes } from './auth.mjs';
import { createAccountRoutes } from './account.mjs';
import { createPlatformRoutes } from './platform.mjs';
import { createAnalyticsRoutes } from './analytics.mjs';
import { createRoomPublicRoutes } from './room-public.mjs';
import { createRoomHostRoutes } from './room-host.mjs';
import { createStaticRoutes } from './static.mjs';
import { clientIp, json } from '../http/utils.mjs';

export function createRouter(ctx) {
  const handlers = [
    createHealthRoutes(ctx),
    createBillingWebhookRoutes(ctx),
    createAuthRoutes(ctx),
    createAccountRoutes(ctx),
    createPlatformRoutes(ctx),
    createAnalyticsRoutes(ctx),
    createRoomPublicRoutes(ctx),
    createRoomHostRoutes(ctx),
    createStaticRoutes(ctx),
  ];

  return async function dispatch(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      json(res, 400, { code: 'bad_request', error: 'Malformed URL' });
      return;
    }

    const pathname = url.pathname;
    try {
      for (const handler of handlers) {
        const handled = await handler(req, res, url);
        if (handled) return;
      }

      if (pathname.startsWith('/api/')) {
        ctx.services.telemetry?.recordSignal?.('unknown_api_404', {
          actorId: `ip:${clientIp(req)}`,
          pathname,
          reason: 'unknown_api_endpoint',
        });
        json(res, 404, { error: 'no such endpoint' });
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
    } catch (err) {
      ctx.services.telemetry?.captureException?.(err, { path: pathname, method: req.method });
      console.error(`[router] unhandled error on ${req.method} ${pathname}:`, err?.message || err);
      if (!res.headersSent) {
        json(res, 500, { code: 'internal_error', error: '服务暂时不可用，请稍后重试' });
      } else if (!res.writableEnded) {
        try { res.end(); } catch { /* ignore */ }
      }
    }
  };
}
