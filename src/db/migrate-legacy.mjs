import fs from 'node:fs';
import path from 'node:path';
import { withTx } from './index.mjs';
import {
  clean,
  clampInt,
  shortId,
  normalizeSongInput,
  normalizeTheme,
  detectImageMime,
} from '../core/sanitize.mjs';

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, ent.name);
    const to = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyDirRecursive(from, to);
    } else if (ent.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

function moveSheetsDirectory(srcSheetsDir, dstSheetsDir) {
  if (!fs.existsSync(srcSheetsDir)) return { moved: false, method: 'none' };
  const entries = fs.readdirSync(srcSheetsDir).filter((n) => !n.startsWith('.'));
  if (entries.length === 0) return { moved: false, method: 'empty' };

  fs.mkdirSync(path.dirname(dstSheetsDir), { recursive: true });
  if (fs.existsSync(dstSheetsDir)) {
    // Merge per song directory if target already exists
    for (const name of entries) {
      const from = path.join(srcSheetsDir, name);
      const to = path.join(dstSheetsDir, name);
      if (fs.existsSync(to)) continue;
      try {
        fs.renameSync(from, to);
      } catch (err) {
        if (err && err.code === 'EXDEV') {
          copyDirRecursive(from, to);
        } else {
          throw err;
        }
      }
    }
    return { moved: true, method: 'merge_rename' };
  }

  try {
    fs.renameSync(srcSheetsDir, dstSheetsDir);
    return { moved: true, method: 'atomic_rename' };
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      copyDirRecursive(srcSheetsDir, dstSheetsDir);
      return { moved: true, method: 'cross_device_copy' };
    }
    throw err;
  }
}

function backupLegacyFlatFiles(dataDir, backupsDir) {
  const legacyFiles = ['songs.json', 'queue.json', 'settings.json', 'wishlist.json', 'tip.png'];
  const existing = legacyFiles.filter((f) => fs.existsSync(path.join(dataDir, f)));
  if (existing.length === 0) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dst = path.join(backupsDir, `v2-flat-${stamp}`);
  fs.mkdirSync(dst, { recursive: true });
  for (const f of existing) {
    fs.copyFileSync(path.join(dataDir, f), path.join(dst, f));
  }
  return dst;
}

export function migrateOrSeedDatabase({
  db,
  config,
  tenantsRepo,
  repertoireRepo,
  storage,
}) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.tenantsDir, { recursive: true });

  const existingCount = tenantsRepo.countAll();
  if (existingCount > 0) {
    const rootTenant = tenantsRepo.getFeaturedRoot();
    if (rootTenant) {
      storage.ensureTenantDirs(rootTenant.id);
    }
    return {
      mode: 'existing',
      tenant: rootTenant,
      generatedHostKey: null,
    };
  }

  const legacySongsFile = path.join(config.dataDir, 'songs.json');
  const legacyQueueFile = path.join(config.dataDir, 'queue.json');
  const legacySettingsFile = path.join(config.dataDir, 'settings.json');
  const legacyWishlistFile = path.join(config.dataDir, 'wishlist.json');
  const legacyTipFile = path.join(config.dataDir, 'tip.png');
  const legacySheetsDir = path.join(config.dataDir, 'sheets');

  const isRepoDataDir = path.resolve(config.dataDir) === path.resolve(config.rootDir, 'data');
  const hasLegacyRuntime =
    fs.existsSync(legacyQueueFile) ||
    fs.existsSync(legacySettingsFile) ||
    fs.existsSync(legacyWishlistFile) ||
    fs.existsSync(legacyTipFile) ||
    (fs.existsSync(legacySheetsDir) && fs.readdirSync(legacySheetsDir).length > 0) ||
    (!isRepoDataDir && fs.existsSync(legacySongsFile));

  const now = Date.now();

  if (hasLegacyRuntime) {
    const backupDir = backupLegacyFlatFiles(config.dataDir, config.backupsDir);
    const savedSongs = readJsonSafe(legacySongsFile, []);
    const savedQueue = readJsonSafe(legacyQueueFile, null);
    const savedSettings = readJsonSafe(legacySettingsFile, null);
    const savedWishlist = readJsonSafe(legacyWishlistFile, []);

    const savedKey = savedQueue && typeof savedQueue.hostKey === 'string' && savedQueue.hostKey
      ? clean(savedQueue.hostKey, 128)
      : '';
    const effectiveStageKey = config.hostKey || savedKey || shortId('k');
    const accepting = savedQueue && typeof savedQueue === 'object' ? savedQueue.accepting !== false : true;

    const maxPerUser = savedSettings
      ? clampInt(savedSettings.maxPerUser ?? savedSettings.maxPending, 1, 10, config.defaultMaxPerUser)
      : config.defaultMaxPerUser;
    const fairQueue = savedSettings ? savedSettings.fairQueue !== false : true;
    const defaultTheme = savedSettings ? normalizeTheme(savedSettings.defaultTheme, 'light') : 'light';
    const stageName = savedSettings ? clean(savedSettings.stageName || '', 40) : '';
    const tipPrompt = savedSettings ? clean(savedSettings.tipPrompt || '', 80) : '';

    let counts = { songs: 0, sheets: 0, queue: 0, wishlist: 0 };

    const { tenant } = withTx(db, () => {
      const created = tenantsRepo.create({
        id: config.defaultTenantId,
        ownerUserId: null,
        slug: config.defaultTenantSlug,
        displayName: stageName || config.defaultTenantSlug,
        stageName,
        locale: 'zh',
        timezone: 'Asia/Shanghai',
        defaultTheme,
        accepting,
        fairQueue,
        maxPerUser,
        maxWaiting: config.defaultMaxWaiting,
        tipPrompt,
        planId: 'lifetime',
        rentalStatus: 'active',
        expiresAt: null,
        isFeaturedRoot: true,
        stageKey: effectiveStageKey,
        allowDefaultSlug: true,
        now,
      });

      const songIns = db.prepare(`
        INSERT OR REPLACE INTO songs (
          id, tenant_id, title, artist, tag, key_note, bpm,
          chord_progression, lyrics, external_tab_url, enabled,
          sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const sheetIns = db.prepare(`
        INSERT OR REPLACE INTO song_sheets (
          id, tenant_id, song_id, file_name, mime, ext, size_bytes, sha256, uploaded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)
      `);

      const validSongs = (Array.isArray(savedSongs) ? savedSongs : [])
        .filter((s) => s && typeof s.title === 'string' && s.title.trim())
        .map(normalizeSongInput);

      validSongs.forEach((s, idx) => {
        songIns.run(
          s.id, created.tenant.id, s.title, s.artist, s.tag,
          s.keyNote, s.bpm, s.chordProgression, s.lyrics,
          s.externalTabUrl, s.enabled ? 1 : 0, idx, now, now
        );
        counts.songs += 1;
        for (const sh of s.sheets) {
          sheetIns.run(sh.id, created.tenant.id, s.id, sh.name, sh.mime, sh.ext, sh.size, sh.uploadedAt);
          counts.sheets += 1;
        }
      });

      const queueIns = db.prepare(`
        INSERT OR REPLACE INTO queue_items (
          id, tenant_id, song_id, title, artist, key_note,
          nickname, message, status, pinned, pin_order,
          client_id, owner_tag, created_at, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
      `);

      const rawQueue = Array.isArray(savedQueue?.queue) ? savedQueue.queue : [];
      for (const r of rawQueue) {
        if (!r || !r.id || !r.title) continue;
        const status = ['waiting', 'playing', 'done', 'skipped', 'cancelled'].includes(r.status)
          ? r.status
          : 'waiting';
        queueIns.run(
          clean(String(r.id), 64),
          created.tenant.id,
          clean(String(r.songId || ''), 64),
          clean(String(r.title), 60),
          clean(String(r.artist || ''), 40),
          clean(String(r.keyNote || ''), 60),
          clean(String(r.nickname || ''), 20) || '现场观众',
          clean(String(r.message || ''), 60),
          status,
          r.pinned ? 1 : 0,
          Number(r.pinOrder) || 0,
          clean(String(r.clientId || ''), 64),
          Number(r.createdAt) || now,
          r.startedAt ? Number(r.startedAt) : null,
          r.finishedAt ? Number(r.finishedAt) : null
        );
        counts.queue += 1;
      }

      const wishIns = db.prepare(`
        INSERT OR IGNORE INTO wishlist_items (
          id, tenant_id, norm_key, title, artist, votes, voters_json, notes_json, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const w of Array.isArray(savedWishlist) ? savedWishlist : []) {
        if (!w || !w.id || !w.title) continue;
        const t = clean(String(w.title), 60);
        const a = clean(String(w.artist || ''), 40);
        const normKey = `${t.toLowerCase()}::${a.toLowerCase()}`;
        const status = ['pending', 'learning', 'learned', 'dismissed'].includes(w.status) ? w.status : 'pending';
        wishIns.run(
          clean(String(w.id), 64),
          created.tenant.id,
          normKey,
          t,
          a,
          Math.max(1, Number(w.votes) || 1),
          JSON.stringify(Array.isArray(w.voters) ? w.voters : []),
          JSON.stringify(Array.isArray(w.notes) ? w.notes.slice(0, 10) : []),
          status,
          Number(w.createdAt) || now,
          Number(w.updatedAt) || now
        );
        counts.wishlist += 1;
      }

      return created;
    });

    storage.ensureTenantDirs(tenant.id);
    const sheetsMove = moveSheetsDirectory(legacySheetsDir, storage.tenantSheetsDir(tenant.id));

    let tipMigrated = false;
    if (fs.existsSync(legacyTipFile)) {
      try {
        const buf = fs.readFileSync(legacyTipFile);
        const mime = detectImageMime(buf);
        if (mime && buf.length > 0) {
          const meta = storage.saveTipImage(tenant.id, buf, mime);
          tenantsRepo.updateTipMeta(tenant.id, meta);
          tipMigrated = true;
        }
      } catch (err) {
        console.error('Failed to migrate legacy tip.png:', err.message);
      }
    }

    const receipt = {
      version: 3,
      migratedAt: new Date(now).toISOString(),
      tenantId: tenant.id,
      slug: tenant.slug,
      backupDir,
      sheetsMove,
      tipMigrated,
      counts,
    };
    try {
      fs.writeFileSync(path.join(config.dataDir, '.migrated-v3.json'), JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    } catch {
      // Non-fatal receipt write error
    }

    return {
      mode: 'migrated_legacy',
      tenant: tenantsRepo.getById(tenant.id),
      generatedHostKey: config.hostKey ? null : effectiveStageKey,
      counts,
      backupDir,
      sheetsMove,
    };
  }

  // Fresh boot: create default tenant and seed from data/songs.json (or songs.sample.json)
  const effectiveStageKey = config.hostKey || shortId('k');
  const { tenant, plainStageKey } = tenantsRepo.create({
    id: config.defaultTenantId,
    ownerUserId: null,
    slug: config.defaultTenantSlug,
    displayName: '',
    stageName: '',
    locale: 'zh',
    timezone: 'Asia/Shanghai',
    defaultTheme: 'light',
    accepting: true,
    fairQueue: true,
    maxPerUser: config.defaultMaxPerUser,
    maxWaiting: config.defaultMaxWaiting,
    planId: 'lifetime',
    rentalStatus: 'active',
    expiresAt: null,
    isFeaturedRoot: true,
    stageKey: effectiveStageKey,
    allowDefaultSlug: true,
    now,
  });

  storage.ensureTenantDirs(tenant.id);

  const seedSource = fs.existsSync(config.seedSongsFile)
    ? config.seedSongsFile
    : config.sampleSongsFile;
  const seedSongs = fs.existsSync(seedSource) ? readJsonSafe(seedSource, []) : [];
  if (Array.isArray(seedSongs) && seedSongs.length > 0) {
    repertoireRepo.importSongs(tenant.id, seedSongs, 'replace');
  }

  return {
    mode: 'fresh_seed',
    tenant: tenantsRepo.getById(tenant.id),
    generatedHostKey: config.hostKey ? null : plainStageKey,
  };
}
