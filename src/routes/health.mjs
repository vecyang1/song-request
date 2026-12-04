export function createHealthRoutes(ctx) {
  const { config, sse, startedAt } = ctx;

  return async function handleHealth(req, res, url) {
    const method = req.method || 'GET';
    if (url.pathname !== '/health' || (method !== 'GET' && method !== 'HEAD')) {
      return false;
    }

    const accepting = typeof ctx.getDefaultAccepting === 'function'
      ? Boolean(ctx.getDefaultAccepting())
      : true;

    const payload = {
      ok: true,
      service: 'song-request',
      version: config.version,
      mode: 'multi-tenant',
      uptimeSec: Math.floor((Date.now() - (startedAt || config.startedAt)) / 1000),
      clients: sse ? sse.totalClients() : 0,
      activeTenants: sse ? sse.activeTenantCount() : 0,
      accepting,
    };

    const body = JSON.stringify(payload);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(method === 'HEAD' ? undefined : body);
    return true;
  };
}
