// Tenant-partitioned Server-Sent Events (SSE) Hub.
// Enforces strict room isolation and computes shared room state ONCE per broadcast.

function writeFrame(res, payloadStr) {
  try {
    res.write(`data: ${payloadStr}\n\n`);
  } catch {
    // Broken pipe cleaned up on req 'close'
  }
}

export function createSseHub({
  buildSharedAudience,
  personalizeAudience,
  buildHost,
  heartbeatMs = 25000,
} = {}) {
  const rooms = new Map(); // tenantId -> Set<SseClient>
  let heartbeatTimer = null;

  function roomSet(tenantId, create = false) {
    let set = rooms.get(tenantId);
    if (!set && create) {
      set = new Set();
      rooms.set(tenantId, set);
    }
    return set || null;
  }

  function countsForTenant(tenantId) {
    const set = roomSet(tenantId, false);
    if (!set) return { total: 0, audienceClients: 0, hostClients: 0 };
    let audienceClients = 0;
    let hostClients = 0;
    for (const c of set) {
      if (c.host) hostClients += 1;
      else audienceClients += 1;
    }
    return { total: set.size, audienceClients, hostClients };
  }

  function totalClients() {
    let total = 0;
    for (const set of rooms.values()) {
      total += set.size;
    }
    return total;
  }

  function activeTenantCount() {
    let n = 0;
    for (const set of rooms.values()) {
      if (set.size > 0) n += 1;
    }
    return n;
  }

  function broadcastTenant(tenantId, { hostsOnly = false } = {}) {
    const set = roomSet(tenantId, false);
    if (!set || set.size === 0) return;

    let hasHost = false;
    let hasAud = false;
    for (const c of set) {
      if (c.host) hasHost = true;
      else hasAud = true;
    }

    let hostPayloadStr = null;
    if (hasHost && typeof buildHost === 'function') {
      const sampleHostClient = Array.from(set).find((c) => c.host);
      const hostObj = buildHost(tenantId, sampleHostClient?.req);
      if (hostObj) hostPayloadStr = JSON.stringify(hostObj);
    }

    let sharedAudience = null;
    if (!hostsOnly && hasAud && typeof buildSharedAudience === 'function') {
      sharedAudience = buildSharedAudience(tenantId);
    }

    for (const c of set) {
      if (c.host) {
        if (hostPayloadStr) writeFrame(c.res, hostPayloadStr);
      } else if (!hostsOnly && sharedAudience && typeof personalizeAudience === 'function') {
        const personalized = personalizeAudience(sharedAudience, c.clientId, tenantId);
        writeFrame(c.res, JSON.stringify(personalized));
      }
    }
  }

  function attachClient({ tenantId, req, res, host = false, clientId = '' }) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    res.write('retry: 2000\n\n');

    const client = { tenantId, req, res, host: Boolean(host), clientId: clientId || '' };
    const set = roomSet(tenantId, true);
    set.add(client);

    if (client.host && typeof buildHost === 'function') {
      const hostObj = buildHost(tenantId, req);
      if (hostObj) writeFrame(res, JSON.stringify(hostObj));
    } else if (!client.host && typeof buildSharedAudience === 'function' && typeof personalizeAudience === 'function') {
      const snap = buildSharedAudience(tenantId);
      if (snap) {
        writeFrame(res, JSON.stringify(personalizeAudience(snap, client.clientId, tenantId)));
      }
      broadcastTenant(tenantId, { hostsOnly: true });
    }

    req.on('close', () => {
      const currentSet = roomSet(tenantId, false);
      if (currentSet) {
        currentSet.delete(client);
        if (currentSet.size === 0) {
          rooms.delete(tenantId);
        } else {
          broadcastTenant(tenantId, { hostsOnly: true });
        }
      }
    });

    return client;
  }

  function startHeartbeat() {
    if (heartbeatTimer) return;
    heartbeatTimer = setInterval(() => {
      for (const set of rooms.values()) {
        for (const c of set) {
          try { c.res.write(': ping\n\n'); } catch { /* ignore */ }
        }
      }
    }, heartbeatMs);
    heartbeatTimer.unref();
  }

  function closeAll() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    for (const set of rooms.values()) {
      for (const c of set) {
        try { c.res.end(); } catch { /* ignore */ }
      }
    }
    rooms.clear();
  }

  return {
    attachClient,
    broadcastTenant,
    countsForTenant,
    totalClients,
    activeTenantCount,
    startHeartbeat,
    closeAll,
  };
}
