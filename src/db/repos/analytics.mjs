import { toObj, toObjs, withTx } from '../index.mjs';
import {
  clean,
  uuid,
  normalizeLocale,
  normalizeTimezone,
  sanitizeAnalyticsProps,
  serializeCsv,
} from '../../core/sanitize.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_SAMPLE_SIZE = 30;

export const ALLOWED_ANALYTICS_EVENTS = Object.freeze(new Set([
  'page_view',
  'view_item',
  'begin_checkout',
  'sign_up',
  'login',
  'purchase',
  'room_view',
  'song_search',
  'song_request_submit',
  'song_request_cancel',
  'song_played',
  'wishlist_submit',
  'tip_open',
  'tenant_create',
  'playlist_update',
  'qr_export',
  'app_flywheel_cta_click',
]));

export const ALLOWED_CLIENT_EVENTS = Object.freeze(new Set([
  'page_view',
  'view_item',
  'begin_checkout',
  'room_view',
  'song_search',
  'tip_open',
  'app_flywheel_cta_click',
]));

const VALID_ENTRY_SOURCES = new Set(['qr_scan', 'direct', 'share', 'utm']);
const VALID_DEVICE_CLASSES = new Set(['wechat', 'ios_safari', 'android_chrome', 'mobile_other', 'desktop', 'other']);

function formatHourUtc(tsMs) {
  return new Date(tsMs).toISOString().slice(0, 13); // 'YYYY-MM-DDTHH'
}

function formatDayUtc(tsMs) {
  return new Date(tsMs).toISOString().slice(0, 10); // 'YYYY-MM-DD'
}

function resolveRangeWindow(range, now) {
  if (range === 'today' || range === '24h') {
    return { key: 'today', days: 1, sinceMs: now - DAY_MS };
  }
  if (range === '30d') {
    return { key: '30d', days: 30, sinceMs: now - 30 * DAY_MS };
  }
  if (range === '90d') {
    return { key: '90d', days: 90, sinceMs: now - 90 * DAY_MS };
  }
  return { key: '7d', days: 7, sinceMs: now - 7 * DAY_MS };
}

function getLocalHour(tsMs, timezone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(tsMs));
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    return Number.isFinite(h) && h >= 0 && h <= 23 ? h : new Date(tsMs).getUTCHours();
  } catch {
    return new Date(tsMs).getUTCHours();
  }
}

function getLocalDay(tsMs, timezone) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(tsMs));
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback below
  }
  return formatDayUtc(tsMs);
}

function toSplitList(countMap) {
  const entries = Array.from(countMap.entries()).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((sum, [, c]) => sum + c, 0);
  return entries.map(([key, count]) => ({
    key,
    count,
    pct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
  }));
}

export function createAnalyticsRepo(db) {
  const insertEventStmt = db.prepare(`
    INSERT OR IGNORE INTO analytics_events (
      tenant_id, event_id, event_name, visitor_hash, entry_source,
      device_class, ui_locale, country_code, song_id, props_json,
      ga_forwarded, occurred_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const upsertHourlyStmt = db.prepare(`
    INSERT INTO analytics_hourly_rollups (
      tenant_id, hour_utc, event_name, entry_source, device_class, ui_locale, event_count
    ) VALUES (?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(tenant_id, hour_utc, event_name, entry_source, device_class, ui_locale)
    DO UPDATE SET event_count = event_count + 1
  `);

  const upsertSongDailyStmt = db.prepare(`
    INSERT INTO analytics_song_daily (
      tenant_id, day_utc, song_id, title_snapshot, requests_count, played_count, cancelled_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, day_utc, song_id)
    DO UPDATE SET
      title_snapshot = CASE WHEN excluded.title_snapshot != '' THEN excluded.title_snapshot ELSE analytics_song_daily.title_snapshot END,
      requests_count = analytics_song_daily.requests_count + excluded.requests_count,
      played_count = analytics_song_daily.played_count + excluded.played_count,
      cancelled_count = analytics_song_daily.cancelled_count + excluded.cancelled_count
  `);

  function recordEvent({
    tenantId = '__platform__',
    eventId = uuid(),
    eventName,
    visitorHash = 'anon',
    entrySource = 'direct',
    deviceClass = 'other',
    uiLocale = 'zh',
    countryCode = 'ZZ',
    songId = null,
    songTitleSnapshot = '',
    props = {},
    gaForwarded = 0,
    occurredAt = Date.now(),
  }) {
    if (!ALLOWED_ANALYTICS_EVENTS.has(eventName)) {
      return { inserted: false, reason: 'disallowed_event', eventId };
    }

    const safeTenant = clean(String(tenantId || '__platform__'), 64) || '__platform__';
    const safeEventId = clean(String(eventId || uuid()), 96);
    const safeVisitor = clean(String(visitorHash || 'anon'), 64);
    const safeEntry = VALID_ENTRY_SOURCES.has(entrySource) ? entrySource : 'direct';
    const safeDevice = VALID_DEVICE_CLASSES.has(deviceClass) ? deviceClass : 'other';
    const safeLocale = normalizeLocale(uiLocale, 'zh');
    const safeCountry = /^[A-Z]{2}$/.test(String(countryCode || '').toUpperCase())
      ? String(countryCode).toUpperCase()
      : 'ZZ';
    const safeSongId = songId ? clean(String(songId), 64) : null;
    const safeProps = sanitizeAnalyticsProps(props);
    const ts = Number.isFinite(Number(occurredAt)) ? Math.floor(Number(occurredAt)) : Date.now();

    return withTx(db, () => {
      const res = insertEventStmt.run(
        safeTenant,
        safeEventId,
        eventName,
        safeVisitor,
        safeEntry,
        safeDevice,
        safeLocale,
        safeCountry,
        safeSongId,
        JSON.stringify(safeProps),
        Number(gaForwarded) || 0,
        ts
      );

      const inserted = Number(res.changes || 0) > 0;
      if (inserted) {
        upsertHourlyStmt.run(
          safeTenant,
          formatHourUtc(ts),
          eventName,
          safeEntry,
          safeDevice,
          safeLocale
        );

        if (safeSongId && (eventName === 'song_request_submit' || eventName === 'song_played' || eventName === 'song_request_cancel')) {
          const reqInc = eventName === 'song_request_submit' ? 1 : 0;
          const playInc = eventName === 'song_played' ? 1 : 0;
          const cancelInc = eventName === 'song_request_cancel' ? 1 : 0;
          upsertSongDailyStmt.run(
            safeTenant,
            formatDayUtc(ts),
            safeSongId,
            clean(songTitleSnapshot || '', 60),
            reqInc,
            playInc,
            cancelInc
          );
        }
      }

      return { inserted, eventId: safeEventId };
    });
  }

  function markGaForwarded(eventId, status = 1) {
    if (!eventId) return false;
    const res = db.prepare('UPDATE analytics_events SET ga_forwarded = ? WHERE event_id = ?')
      .run(Number(status) || 1, eventId);
    return Number(res.changes || 0) > 0;
  }

  function summary(tenantId, { range = '7d', timezone = 'Asia/Shanghai', now = Date.now() } = {}) {
    const win = resolveRangeWindow(range, now);
    const tz = normalizeTimezone(timezone, 'Asia/Shanghai');

    const events = toObjs(
      db.prepare(`
        SELECT event_name, visitor_hash, entry_source, device_class, ui_locale, country_code, song_id, occurred_at
        FROM analytics_events
        WHERE tenant_id = ? AND occurred_at >= ?
        ORDER BY occurred_at ASC
      `).all(tenantId, win.sinceMs)
    );

    const uniqueViewers = new Set();
    const uniqueRequesters = new Set();
    const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, views: 0, requests: 0 }));
    const dailyMap = new Map();
    const entryMap = new Map();
    const deviceMap = new Map();
    const localeMap = new Map();
    const countryMap = new Map();

    let roomViews = 0;
    let qrScans = 0;
    let directViews = 0;
    let shareViews = 0;
    let songsRequested = 0;
    let songsPlayed = 0;
    let songsCancelled = 0;
    let wishlistSubmits = 0;
    let tipOpens = 0;

    for (const ev of events) {
      const dayKey = getLocalDay(ev.occurred_at, tz);
      if (!dailyMap.has(dayKey)) {
        dailyMap.set(dayKey, { day: dayKey, views: 0, requests: 0, visitors: new Set() });
      }
      const dBucket = dailyMap.get(dayKey);
      const localHour = getLocalHour(ev.occurred_at, tz);

      if (ev.event_name === 'room_view') {
        roomViews += 1;
        uniqueViewers.add(ev.visitor_hash);
        dBucket.views += 1;
        dBucket.visitors.add(ev.visitor_hash);
        hourly[localHour].views += 1;

        if (ev.entry_source === 'qr_scan') qrScans += 1;
        else if (ev.entry_source === 'share') shareViews += 1;
        else directViews += 1;

        entryMap.set(ev.entry_source, (entryMap.get(ev.entry_source) || 0) + 1);
        deviceMap.set(ev.device_class, (deviceMap.get(ev.device_class) || 0) + 1);
        localeMap.set(ev.ui_locale, (localeMap.get(ev.ui_locale) || 0) + 1);
        if (ev.country_code && ev.country_code !== 'ZZ') {
          countryMap.set(ev.country_code, (countryMap.get(ev.country_code) || 0) + 1);
        }
      } else if (ev.event_name === 'song_request_submit') {
        songsRequested += 1;
        uniqueRequesters.add(ev.visitor_hash);
        uniqueViewers.add(ev.visitor_hash);
        dBucket.requests += 1;
        dBucket.visitors.add(ev.visitor_hash);
        hourly[localHour].requests += 1;
      } else if (ev.event_name === 'song_played') {
        songsPlayed += 1;
      } else if (ev.event_name === 'song_request_cancel') {
        songsCancelled += 1;
      } else if (ev.event_name === 'wishlist_submit') {
        wishlistSubmits += 1;
      } else if (ev.event_name === 'tip_open') {
        tipOpens += 1;
      }
    }

    const sinceDayUtc = formatDayUtc(win.sinceMs);
    const topSongs = toObjs(
      db.prepare(`
        SELECT song_id,
               MAX(title_snapshot) AS title,
               SUM(requests_count) AS requests,
               SUM(played_count) AS played,
               SUM(cancelled_count) AS cancelled
        FROM analytics_song_daily
        WHERE tenant_id = ? AND day_utc >= ?
        GROUP BY song_id
        ORDER BY requests DESC, played DESC
        LIMIT 20
      `).all(tenantId, sinceDayUtc)
    ).map((r) => ({
      songId: r.song_id,
      title: r.title || r.song_id,
      requests: Number(r.requests) || 0,
      played: Number(r.played) || 0,
      cancelled: Number(r.cancelled) || 0,
    }));

    const wishlistGaps = toObjs(
      db.prepare(`
        SELECT id, title, artist, votes, status, updated_at
        FROM wishlist_items
        WHERE tenant_id = ? AND status = 'pending'
        ORDER BY votes DESC, updated_at DESC
        LIMIT 10
      `).all(tenantId)
    ).map((w) => ({
      id: w.id,
      title: w.title,
      artist: w.artist || '',
      votes: Number(w.votes) || 1,
      status: w.status,
      updatedAt: w.updated_at,
    }));

    const uniqueCount = uniqueViewers.size;
    const sampleSufficient = uniqueCount >= MIN_SAMPLE_SIZE;
    const conversionRate = uniqueCount > 0
      ? Math.round((uniqueRequesters.size / uniqueCount) * 1000) / 10
      : 0;

    // Aggregate top 5 countries + other
    const countrySorted = toSplitList(countryMap);
    const topCountries = countrySorted.slice(0, 5);
    if (countrySorted.length > 5) {
      const restCount = countrySorted.slice(5).reduce((s, x) => s + x.count, 0);
      const totalC = countrySorted.reduce((s, x) => s + x.count, 0);
      topCountries.push({
        key: 'OTHER',
        count: restCount,
        pct: totalC > 0 ? Math.round((restCount / totalC) * 1000) / 10 : 0,
      });
    }

    const dailyTrend = Array.from(dailyMap.values())
      .sort((a, b) => a.day.localeCompare(b.day))
      .map((d) => ({
        day: d.day,
        views: d.views,
        requests: d.requests,
        uniqueListeners: d.visitors.size,
      }));

    return {
      range: win.key,
      timezone: tz,
      sinceMs: win.sinceMs,
      generatedAt: now,
      kpis: {
        roomViews,
        qrScans,
        directViews,
        shareViews,
        uniqueListeners: uniqueCount,
        uniqueRequesters: uniqueRequesters.size,
        songsRequested,
        songsPlayed,
        songsCancelled,
        wishlistSubmits,
        tipOpens,
        conversionRate,
        sampleSize: uniqueCount,
        minSample: MIN_SAMPLE_SIZE,
        sampleSufficient,
      },
      hourlyActivity: hourly,
      dailyTrend,
      topSongs,
      wishlistGaps,
      entrySourceSplit: toSplitList(entryMap),
      deviceSplit: toSplitList(deviceMap),
      localeSplit: toSplitList(localeMap),
      countrySplit: topCountries,
    };
  }

  function exportData(tenantId, { range = '30d', format = 'json', timezone = 'Asia/Shanghai', now = Date.now() } = {}) {
    const report = summary(tenantId, { range, timezone, now });
    if (format === 'csv') {
      const headers = ['section', 'key', 'label', 'views_or_requests', 'played', 'cancelled', 'extra'];
      const rows = [
        ['kpi', 'room_views', 'Room Views', report.kpis.roomViews, '', '', `qr=${report.kpis.qrScans};direct=${report.kpis.directViews}`],
        ['kpi', 'unique_listeners', 'Unique Listeners', report.kpis.uniqueListeners, '', '', `sample_sufficient=${report.kpis.sampleSufficient}`],
        ['kpi', 'songs_requested', 'Songs Requested', report.kpis.songsRequested, report.kpis.songsPlayed, report.kpis.songsCancelled, `conversion_pct=${report.kpis.conversionRate}`],
        ['kpi', 'wishlist_submits', 'Wishlist Submits', report.kpis.wishlistSubmits, '', '', ''],
        ['kpi', 'tip_opens', 'Tip Opens', report.kpis.tipOpens, '', '', ''],
        ...report.topSongs.map((s) => ['top_song', s.songId, s.title, s.requests, s.played, s.cancelled, '']),
        ...report.wishlistGaps.map((w) => ['wishlist_gap', w.id, w.title, w.votes, '', '', w.artist]),
        ...report.dailyTrend.map((d) => ['daily', d.day, d.day, d.views, d.requests, '', `unique=${d.uniqueListeners}`]),
      ];
      return {
        contentType: 'text/csv; charset=utf-8',
        ext: 'csv',
        body: serializeCsv(headers, rows, { bom: true }),
      };
    }
    return {
      contentType: 'application/json; charset=utf-8',
      ext: 'json',
      body: JSON.stringify(report, null, 2) + '\n',
    };
  }

  function platformOverview({ now = Date.now() } = {}) {
    const since24h = now - DAY_MS;
    const since7d = now - 7 * DAY_MS;
    const row24h = toObj(
      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN event_name = 'room_view' THEN 1 ELSE 0 END), 0) AS views_24h,
          COALESCE(SUM(CASE WHEN event_name = 'song_request_submit' THEN 1 ELSE 0 END), 0) AS requests_24h
        FROM analytics_events
        WHERE occurred_at >= ?
      `).get(since24h)
    );
    const row7d = toObj(
      db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN event_name = 'room_view' THEN 1 ELSE 0 END), 0) AS views_7d,
          COALESCE(SUM(CASE WHEN event_name = 'song_request_submit' THEN 1 ELSE 0 END), 0) AS requests_7d
        FROM analytics_events
        WHERE occurred_at >= ?
      `).get(since7d)
    );
    return {
      views24h: Number(row24h?.views_24h || 0),
      requests24h: Number(row24h?.requests_24h || 0),
      views7d: Number(row7d?.views_7d || 0),
      requests7d: Number(row7d?.requests_7d || 0),
    };
  }

  function pruneRetention({ rawDays = 90, hourlyDays = 180, songDailyDays = 730, now = Date.now() } = {}) {
    const rawCut = now - rawDays * DAY_MS;
    const hourlyCut = formatHourUtc(now - hourlyDays * DAY_MS);
    const songCut = formatDayUtc(now - songDailyDays * DAY_MS);
    return withTx(db, () => {
      const r1 = db.prepare('DELETE FROM analytics_events WHERE occurred_at < ?').run(rawCut);
      const r2 = db.prepare('DELETE FROM analytics_hourly_rollups WHERE hour_utc < ?').run(hourlyCut);
      const r3 = db.prepare('DELETE FROM analytics_song_daily WHERE day_utc < ?').run(songCut);
      return {
        rawDeleted: Number(r1.changes || 0),
        hourlyDeleted: Number(r2.changes || 0),
        songDailyDeleted: Number(r3.changes || 0),
      };
    });
  }

  return {
    recordEvent,
    markGaForwarded,
    summary,
    exportData,
    platformOverview,
    pruneRetention,
  };
}
