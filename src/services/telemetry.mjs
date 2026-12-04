// Lightweight Server Observability & Authenticated Recon Risk Tracker:
// - Reuses `wi-web-kit/telemetry` (`parseSentryDsn`, `scrubSensitiveText`, `sanitizeTelemetryAttributes`)
//   for non-blocking Sentry Envelope capture (<=2 KB, zero SDK overhead).
// - Non-blocking server HyperDX OTLP HTTP log forwarding (no-op when unconfigured).
// - Authenticated Recon Guard tracker (`honeypot_route`, `cross_tenant_idor`, `malformed_enum_probe`,
//   `unknown_api_404` -> `allow` | `throttle` | `suspend`), upgrading automatically to `wi-web-kit/recon-guard`
//   when available in future kit versions.
import crypto from 'node:crypto';
import {
  parseSentryDsn,
  sanitizeTelemetryAttributes,
  scrubSensitiveText,
} from 'wi-web-kit/telemetry';
import { clean } from '../core/sanitize.mjs';

const TELEMETRY_TIMEOUT_MS = 4000;
const RECON_WINDOW_MS = 15 * 60 * 1000;
const THROTTLE_THRESHOLD = 60;
const SUSPEND_THRESHOLD = 100;
const MAX_ACTORS = 500;
const MAX_EVENTS = 200;

const SIGNAL_WEIGHTS = Object.freeze({
  honeypot_route: 50,
  cross_tenant_idor: 45,
  malformed_enum_probe: 20,
  unknown_api_404: 10,
});

function toOtlpAttributes(attrs = {}) {
  const safe = sanitizeTelemetryAttributes(attrs);
  const out = [];
  for (const [key, value] of Object.entries(safe)) {
    if (typeof value === 'boolean') {
      out.push({ key, value: { boolValue: value } });
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out.push({ key, value: Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value } });
    } else {
      out.push({ key, value: { stringValue: String(value) } });
    }
  }
  return out;
}

export function createTelemetryService(config, {
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  const parsedDsn = config?.observability?.sentryDsn
    ? parseSentryDsn(config.observability.sentryDsn)
    : null;
  const hyperdxEndpoint = clean(String(config?.observability?.hyperdxEndpoint || ''), 256);
  const hyperdxApiKey = clean(String(config?.observability?.hyperdxApiKey || ''), 256);
  const serviceName = 'song-request';
  const serviceVersion = config?.version || '3.0.0';
  const environment = config?.nodeEnv || 'production';

  const actors = new Map();
  const events = [];
  let externalReconGuard = null;

  // Attempt optional upgrade to wi-web-kit/recon-guard if a newer tag is installed.
  const reconModuleSpecifier = 'wi-web-kit/recon-guard';
  void import(reconModuleSpecifier)
    .then((mod) => {
      if (mod && typeof mod.createReconGuard === 'function') {
        externalReconGuard = mod.createReconGuard({ mode: 'enforce', allowLocalhost: !config?.isProd });
      }
    })
    .catch(() => {
      // wi-web-kit v0.5.0 does not ship recon-guard yet; in-memory tracker stays active.
    });

  function postWithTimeout(url, headers, body) {
    if (!url || typeof fetchImpl !== 'function') return Promise.resolve(false);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TELEMETRY_TIMEOUT_MS);
    return fetchImpl(url, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal,
    })
      .then((res) => res.ok)
      .catch(() => false)
      .finally(() => clearTimeout(timer));
  }

  function captureException(err, context = {}) {
    if (!parsedDsn) return false;
    const eventId = crypto.randomBytes(16).toString('hex');
    const errObj = err instanceof Error ? err : new Error(String(err || 'Unknown error'));
    const safeMsg = scrubSensitiveText(errObj.message || 'Unhandled error', 240);
    const safeTags = sanitizeTelemetryAttributes(context);
    const tsSec = Math.floor(now() / 1000);

    const envelopeHeader = JSON.stringify({
      event_id: eventId,
      sent_at: new Date(now()).toISOString(),
    });
    const itemHeader = JSON.stringify({ type: 'event', content_type: 'application/json' });
    const payload = JSON.stringify({
      event_id: eventId,
      timestamp: tsSec,
      platform: 'node',
      level: 'error',
      environment,
      release: `${serviceName}@${serviceVersion}`,
      exception: {
        values: [
          {
            type: clean(errObj.name || 'Error', 64),
            value: safeMsg,
          },
        ],
      },
      tags: safeTags,
    });

    const body = `${envelopeHeader}\n${itemHeader}\n${payload}\n`;
    void postWithTimeout(
      parsedDsn.envelopeUrl,
      { 'Content-Type': 'application/x-sentry-envelope' },
      body
    );
    return true;
  }

  function logEvent(eventName, attrs = {}, severity = 'INFO') {
    if (!hyperdxEndpoint || !hyperdxApiKey) return false;
    const safeName = clean(String(eventName || 'app.event'), 64);
    const sevText = ['DEBUG', 'INFO', 'WARN', 'ERROR'].includes(String(severity).toUpperCase())
      ? String(severity).toUpperCase()
      : 'INFO';
    const sevNum = sevText === 'ERROR' ? 17 : sevText === 'WARN' ? 13 : sevText === 'DEBUG' ? 5 : 9;
    const timeUnixNano = `${BigInt(now()) * 1000000n}`;

    const otlpBody = JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: serviceName } },
              { key: 'service.version', value: { stringValue: serviceVersion } },
              { key: 'deployment.environment', value: { stringValue: environment } },
            ],
          },
          scopeLogs: [
            {
              scope: { name: `${serviceName}.server`, version: serviceVersion },
              logRecords: [
                {
                  timeUnixNano,
                  severityNumber: sevNum,
                  severityText: sevText,
                  body: { stringValue: safeName },
                  attributes: toOtlpAttributes({ event: safeName, ...attrs }),
                },
              ],
            },
          ],
        },
      ],
    });

    void postWithTimeout(
      hyperdxEndpoint,
      {
        'Content-Type': 'application/json',
        Authorization: hyperdxApiKey,
      },
      otlpBody
    );
    return true;
  }

  // ── Recon Guard Risk Tracker ──
  function pruneExpiredActors(ts) {
    for (const [id, st] of actors.entries()) {
      if (!st.suspended && ts - st.windowStartMs > RECON_WINDOW_MS) {
        actors.delete(id);
      }
    }
    while (actors.size > MAX_ACTORS) {
      const oldestKey = actors.keys().next().value;
      if (oldestKey === undefined) break;
      actors.delete(oldestKey);
    }
  }

  function computeDecision(score, suspended) {
    if (suspended || score >= SUSPEND_THRESHOLD) return 'suspend';
    if (score >= THROTTLE_THRESHOLD) return 'throttle';
    return 'allow';
  }

  function recordSignal(kind, { actorId = 'anon', pathname = '', reason = '', detail = '' } = {}) {
    const ts = now();
    pruneExpiredActors(ts);
    const id = clean(String(actorId || 'anon'), 80) || 'anon';
    const signalKind = Object.prototype.hasOwnProperty.call(SIGNAL_WEIGHTS, kind) ? kind : 'unknown_api_404';
    const weight = SIGNAL_WEIGHTS[signalKind];

    if (externalReconGuard && typeof externalReconGuard.recordSignal === 'function') {
      void externalReconGuard.recordSignal(id, signalKind, {
        pathname: clean(pathname, 120),
        reason: clean(reason, 120),
        detail: clean(detail, 120),
      }).catch(() => {});
    }

    let cur = actors.get(id);
    if (!cur || (!cur.suspended && ts - cur.windowStartMs > RECON_WINDOW_MS)) {
      cur = {
        actorId: id,
        score: 0,
        state: 'allow',
        suspended: false,
        windowStartMs: ts,
        lastSignal: signalKind,
        reason: clean(reason || detail || signalKind, 120),
        updatedAt: ts,
      };
    }

    cur.score += weight;
    cur.lastSignal = signalKind;
    cur.reason = clean(reason || detail || signalKind, 120);
    cur.updatedAt = ts;
    if (cur.score >= SUSPEND_THRESHOLD) {
      cur.suspended = true;
    }
    cur.state = computeDecision(cur.score, cur.suspended);
    actors.set(id, cur);

    events.unshift({
      at: ts,
      actorId: id,
      signal: signalKind,
      pathname: clean(pathname, 120),
      reason: cur.reason,
      decision: cur.state,
      score: cur.score,
    });
    if (events.length > MAX_EVENTS) {
      events.length = MAX_EVENTS;
    }

    if (cur.state !== 'allow') {
      logEvent(`recon_guard.${cur.state}`, {
        actor_id: id,
        signal: signalKind,
        score: cur.score,
        pathname: clean(pathname, 120),
      }, 'WARN');
    }

    return {
      actorId: id,
      score: cur.score,
      state: cur.state,
      suspended: cur.suspended,
      signal: signalKind,
    };
  }

  function checkActor(actorId) {
    const ts = now();
    const id = clean(String(actorId || ''), 80);
    if (!id) return { actorId: '', score: 0, state: 'allow', suspended: false };
    const cur = actors.get(id);
    if (!cur) return { actorId: id, score: 0, state: 'allow', suspended: false };
    if (!cur.suspended && ts - cur.windowStartMs > RECON_WINDOW_MS) {
      actors.delete(id);
      return { actorId: id, score: 0, state: 'allow', suspended: false };
    }
    return {
      actorId: id,
      score: cur.score,
      state: cur.state,
      suspended: cur.suspended,
    };
  }

  function unsuspendActor(actorId) {
    const id = clean(String(actorId || ''), 80);
    if (!id || !actors.has(id)) return false;
    actors.delete(id);
    return true;
  }

  function getStatus() {
    const ts = now();
    pruneExpiredActors(ts);
    const list = Array.from(actors.values()).sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
    let throttled = 0;
    let suspended = 0;
    for (const a of list) {
      if (a.state === 'suspend') suspended += 1;
      else if (a.state === 'throttle') throttled += 1;
    }
    return {
      summary: {
        trackedActors: list.length,
        throttled,
        suspended,
        recentEvents: events.length,
      },
      actors: list.slice(0, 50).map((a) => ({
        actorId: a.actorId,
        score: a.score,
        state: a.state,
        lastSignal: a.lastSignal,
        reason: a.reason,
        updatedAt: a.updatedAt,
      })),
      events: events.slice(0, 100),
      observability: {
        sentryWired: Boolean(parsedDsn),
        hyperdxWired: Boolean(hyperdxEndpoint && hyperdxApiKey),
      },
    };
  }

  return {
    captureException,
    logEvent,
    recordSignal,
    checkActor,
    unsuspendActor,
    getStatus,
  };
}
