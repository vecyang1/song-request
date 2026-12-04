import { toObj, toObjs, withTx } from '../index.mjs';
import {
  clean,
  cleanMultiline,
  cleanUrl,
  shortId,
  normalizeSongInput,
  normalizeSheetMeta,
} from '../../core/sanitize.mjs';

function hydrateSheet(raw) {
  const row = toObj(raw);
  if (!row) return null;
  return {
    id: row.id,
    name: row.file_name,
    mime: row.mime,
    ext: row.ext,
    size: Number(row.size_bytes) || 0,
    uploadedAt: row.uploaded_at,
  };
}

function hydrateSongSummary(raw, sheets = []) {
  const row = toObj(raw);
  if (!row) return null;
  const lyricsLen = Number(row.lyrics_len ?? (row.lyrics ? row.lyrics.length : 0));
  return {
    id: row.id,
    title: row.title,
    artist: row.artist || '',
    tag: row.tag || '',
    keyNote: row.key_note || '',
    bpm: row.bpm || '',
    chordProgression: row.chord_progression || '',
    externalTabUrl: row.external_tab_url || '',
    hasLyrics: lyricsLen > 0,
    hasChords: Boolean(row.chord_progression && row.chord_progression.length > 0),
    sheetCount: sheets.length,
    sheets,
    enabled: Boolean(row.enabled),
  };
}

function hydrateSongDetail(raw, sheets = []) {
  const row = toObj(raw);
  if (!row) return null;
  const summary = hydrateSongSummary(row, sheets);
  return {
    ...summary,
    lyrics: row.lyrics || '',
  };
}

function hydrateWish(raw) {
  const row = toObj(raw);
  if (!row) return null;
  let voters = [];
  let notes = [];
  try { voters = JSON.parse(row.voters_json || '[]'); } catch { voters = []; }
  try { notes = JSON.parse(row.notes_json || '[]'); } catch { notes = []; }
  return {
    id: row.id,
    title: row.title,
    artist: row.artist || '',
    votes: Number(row.votes) || 1,
    voters: Array.isArray(voters) ? voters : [],
    notes: Array.isArray(notes) ? notes : [],
    status: row.status || 'pending',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createRepertoireRepo(db) {
  const listPublicStmt = db.prepare(`
    SELECT id, title, artist, tag
    FROM songs
    WHERE tenant_id = ? AND enabled = 1
    ORDER BY sort_order ASC, created_at ASC, rowid ASC
  `);

  const listSummaryStmt = db.prepare(`
    SELECT id, title, artist, tag, key_note, bpm, chord_progression, external_tab_url,
           LENGTH(lyrics) AS lyrics_len, enabled, sort_order, created_at
    FROM songs
    WHERE tenant_id = ?
    ORDER BY sort_order ASC, created_at ASC, rowid ASC
  `);

  const listFullStmt = db.prepare(`
    SELECT *
    FROM songs
    WHERE tenant_id = ?
    ORDER BY sort_order ASC, created_at ASC, rowid ASC
  `);

  const getSongStmt = db.prepare('SELECT * FROM songs WHERE tenant_id = ? AND id = ?');
  const getSongByTitleArtistStmt = db.prepare(`
    SELECT * FROM songs
    WHERE tenant_id = ? AND LOWER(title) = LOWER(?) AND LOWER(artist) = LOWER(?)
    LIMIT 1
  `);
  const listTenantSheetsStmt = db.prepare(`
    SELECT * FROM song_sheets WHERE tenant_id = ? ORDER BY uploaded_at ASC, rowid ASC
  `);
  const listSongSheetsStmt = db.prepare(`
    SELECT * FROM song_sheets WHERE tenant_id = ? AND song_id = ? ORDER BY uploaded_at ASC, rowid ASC
  `);
  const getSheetStmt = db.prepare(`
    SELECT * FROM song_sheets WHERE tenant_id = ? AND song_id = ? AND id = ?
  `);
  const countSongsStmt = db.prepare(`
    SELECT COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END), 0) AS enabled
    FROM songs WHERE tenant_id = ?
  `);
  const maxSortStmt = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM songs WHERE tenant_id = ?');
  const tenantStorageStmt = db.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM song_sheets WHERE tenant_id = ?');
  const globalStorageStmt = db.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM song_sheets');

  function groupSheetsBySong(tenantId) {
    const rows = toObjs(listTenantSheetsStmt.all(tenantId));
    const map = new Map();
    for (const r of rows) {
      const sh = hydrateSheet(r);
      if (!map.has(r.song_id)) map.set(r.song_id, []);
      map.get(r.song_id).push(sh);
    }
    return map;
  }

  function listPublicSongs(tenantId) {
    return toObjs(listPublicStmt.all(tenantId)).map((r) => ({
      id: r.id,
      title: r.title,
      artist: r.artist || '',
      tag: r.tag || '',
    }));
  }

  function listSongs(tenantId, { includeLyrics = false } = {}) {
    const sheetsBySong = groupSheetsBySong(tenantId);
    if (includeLyrics) {
      return toObjs(listFullStmt.all(tenantId)).map((r) =>
        hydrateSongDetail(r, sheetsBySong.get(r.id) || [])
      );
    }
    return toObjs(listSummaryStmt.all(tenantId)).map((r) =>
      hydrateSongSummary(r, sheetsBySong.get(r.id) || [])
    );
  }

  function getSong(tenantId, songId) {
    const row = toObj(getSongStmt.get(tenantId, songId));
    if (!row) return null;
    const sheets = toObjs(listSongSheetsStmt.all(tenantId, songId)).map(hydrateSheet);
    return hydrateSongDetail(row, sheets);
  }

  function getEnabledSong(tenantId, songId) {
    const song = getSong(tenantId, songId);
    if (!song || !song.enabled) return null;
    return song;
  }

  function countSongs(tenantId) {
    const row = toObj(countSongsStmt.get(tenantId));
    const total = Number(row?.total || 0);
    const enabled = Number(row?.enabled || 0);
    return { total, enabled, hidden: Math.max(0, total - enabled) };
  }

  function createSong(tenantId, input, { sortOrder = null, now = Date.now() } = {}) {
    const norm = normalizeSongInput(input);
    if (!norm.title) return null;
    const nextSort = sortOrder !== null ? sortOrder : Number(toObj(maxSortStmt.get(tenantId))?.max_sort ?? -1) + 1;

    withTx(db, () => {
      db.prepare(`
        INSERT INTO songs (
          id, tenant_id, title, artist, tag, key_note, bpm,
          chord_progression, lyrics, external_tab_url, enabled,
          sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        norm.id,
        tenantId,
        norm.title,
        norm.artist,
        norm.tag,
        norm.keyNote,
        norm.bpm,
        norm.chordProgression,
        norm.lyrics,
        norm.externalTabUrl,
        norm.enabled ? 1 : 0,
        nextSort,
        now,
        now
      );
      if (norm.sheets.length > 0) {
        const shStmt = db.prepare(`
          INSERT OR REPLACE INTO song_sheets (
            id, tenant_id, song_id, file_name, mime, ext, size_bytes, sha256, uploaded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)
        `);
        for (const sh of norm.sheets) {
          shStmt.run(sh.id, tenantId, norm.id, sh.name, sh.mime, sh.ext, sh.size, sh.uploadedAt);
        }
      }
    });

    return getSong(tenantId, norm.id);
  }

  function updateSong(tenantId, songId, patch = {}) {
    const cur = getSong(tenantId, songId);
    if (!cur) return null;

    let title = cur.title;
    if (typeof patch.title === 'string') {
      const cleaned = clean(patch.title, 60);
      if (!cleaned) {
        const err = new Error('Title required');
        err.code = 'title_required';
        throw err;
      }
      title = cleaned;
    }

    const artist = typeof patch.artist === 'string' ? clean(patch.artist, 40) : cur.artist;
    const tag = typeof patch.tag === 'string' ? clean(patch.tag, 12) : cur.tag;
    const keyNote = typeof patch.keyNote === 'string' ? clean(patch.keyNote, 60) : cur.keyNote;
    const bpm = (typeof patch.bpm === 'string' || typeof patch.bpm === 'number')
      ? clean(String(patch.bpm), 12)
      : cur.bpm;
    const chordProgression = typeof patch.chordProgression === 'string'
      ? clean(patch.chordProgression, 240)
      : cur.chordProgression;
    const lyrics = typeof patch.lyrics === 'string'
      ? cleanMultiline(patch.lyrics, 40000)
      : cur.lyrics;
    const externalTabUrl = typeof patch.externalTabUrl === 'string'
      ? cleanUrl(patch.externalTabUrl)
      : cur.externalTabUrl;
    const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled;

    db.prepare(`
      UPDATE songs SET
        title = ?, artist = ?, tag = ?, key_note = ?, bpm = ?,
        chord_progression = ?, lyrics = ?, external_tab_url = ?,
        enabled = ?, updated_at = ?
      WHERE tenant_id = ? AND id = ?
    `).run(
      title, artist, tag, keyNote, bpm,
      chordProgression, lyrics, externalTabUrl,
      enabled ? 1 : 0, Date.now(),
      tenantId, songId
    );
    return getSong(tenantId, songId);
  }

  function deleteSong(tenantId, songId) {
    const cur = getSong(tenantId, songId);
    if (!cur) return { deleted: false, sheets: [] };
    db.prepare('DELETE FROM songs WHERE tenant_id = ? AND id = ?').run(tenantId, songId);
    return { deleted: true, sheets: cur.sheets };
  }

  function importSongs(tenantId, entries, mode = 'merge') {
    const normalized = (Array.isArray(entries) ? entries : [])
      .filter((s) => s && typeof s.title === 'string' && s.title.trim())
      .map((s) => normalizeSongInput(s));

    const now = Date.now();
    return withTx(db, () => {
      if (mode === 'replace') {
        const seen = new Set();
        const deduped = [];
        for (const entry of normalized) {
          const k = `${entry.title.toLowerCase()}::${entry.artist.toLowerCase()}`;
          if (seen.has(k)) continue;
          seen.add(k);
          deduped.push(entry);
        }
        db.prepare('DELETE FROM songs WHERE tenant_id = ?').run(tenantId);
        const ins = db.prepare(`
          INSERT INTO songs (
            id, tenant_id, title, artist, tag, key_note, bpm,
            chord_progression, lyrics, external_tab_url, enabled,
            sort_order, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        deduped.forEach((entry, idx) => {
          ins.run(
            entry.id, tenantId, entry.title, entry.artist, entry.tag,
            entry.keyNote, entry.bpm, entry.chordProgression, entry.lyrics,
            entry.externalTabUrl, entry.enabled ? 1 : 0, idx, now, now
          );
        });
        return {
          added: deduped.length,
          updated: 0,
          skipped: normalized.length - deduped.length,
          total: deduped.length,
        };
      }

      let sortIdx = Number(toObj(maxSortStmt.get(tenantId))?.max_sort ?? -1) + 1;
      let added = 0;
      let updated = 0;
      let skipped = 0;

      const ins = db.prepare(`
        INSERT INTO songs (
          id, tenant_id, title, artist, tag, key_note, bpm,
          chord_progression, lyrics, external_tab_url, enabled,
          sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const upd = db.prepare(`
        UPDATE songs SET
          tag = ?, key_note = ?, bpm = ?, chord_progression = ?,
          lyrics = ?, external_tab_url = ?, updated_at = ?
        WHERE tenant_id = ? AND id = ?
      `);

      for (const entry of normalized) {
        const existing = toObj(getSongByTitleArtistStmt.get(tenantId, entry.title, entry.artist));
        if (existing) {
          let changed = false;
          const nextTag = entry.tag && entry.tag !== existing.tag ? (changed = true, entry.tag) : existing.tag;
          const nextKey = entry.keyNote && entry.keyNote !== existing.key_note ? (changed = true, entry.keyNote) : existing.key_note;
          const nextBpm = entry.bpm && entry.bpm !== existing.bpm ? (changed = true, entry.bpm) : existing.bpm;
          const nextChords = entry.chordProgression && entry.chordProgression !== existing.chord_progression
            ? (changed = true, entry.chordProgression)
            : existing.chord_progression;
          const nextLyrics = entry.lyrics && entry.lyrics !== existing.lyrics
            ? (changed = true, entry.lyrics)
            : existing.lyrics;
          const nextUrl = entry.externalTabUrl && entry.externalTabUrl !== existing.external_tab_url
            ? (changed = true, entry.externalTabUrl)
            : existing.external_tab_url;

          if (changed) {
            upd.run(nextTag, nextKey, nextBpm, nextChords, nextLyrics, nextUrl, now, tenantId, existing.id);
            updated += 1;
          } else {
            skipped += 1;
          }
        } else {
          ins.run(
            entry.id, tenantId, entry.title, entry.artist, entry.tag,
            entry.keyNote, entry.bpm, entry.chordProgression, entry.lyrics,
            entry.externalTabUrl, entry.enabled ? 1 : 0, sortIdx++, now, now
          );
          added += 1;
        }
      }

      const { total } = countSongs(tenantId);
      return { added, updated, skipped, total };
    });
  }

  // ── Sheets ──
  function getSheet(tenantId, songId, fileId) {
    return hydrateSheet(getSheetStmt.get(tenantId, songId, fileId));
  }

  function listSheetsForSong(tenantId, songId) {
    return toObjs(listSongSheetsStmt.all(tenantId, songId)).map(hydrateSheet);
  }

  function addSheet(tenantId, songId, meta, sha256 = '') {
    const norm = normalizeSheetMeta(meta);
    if (!norm) return null;
    db.prepare(`
      INSERT INTO song_sheets (
        id, tenant_id, song_id, file_name, mime, ext, size_bytes, sha256, uploaded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(norm.id, tenantId, songId, norm.name, norm.mime, norm.ext, norm.size, sha256, norm.uploadedAt);
    return { sheet: norm, sheets: listSheetsForSong(tenantId, songId) };
  }

  function deleteSheet(tenantId, songId, fileId) {
    const meta = getSheet(tenantId, songId, fileId);
    if (!meta) return { deleted: null, sheets: listSheetsForSong(tenantId, songId) };
    db.prepare('DELETE FROM song_sheets WHERE tenant_id = ? AND song_id = ? AND id = ?').run(tenantId, songId, fileId);
    return { deleted: meta, sheets: listSheetsForSong(tenantId, songId) };
  }

  function getStorageUsageBytes(tenantId) {
    const row = toObj(tenantStorageStmt.get(tenantId));
    return Number(row?.total || 0);
  }

  function getTotalStorageUsageBytes() {
    const row = toObj(globalStorageStmt.get());
    return Number(row?.total || 0);
  }

  // ── Wishlist ──
  const listWishStmt = db.prepare(`
    SELECT * FROM wishlist_items
    WHERE tenant_id = ?
    ORDER BY (CASE WHEN status = 'pending' THEN 0 ELSE 1 END) ASC, votes DESC, updated_at DESC
  `);
  const getWishStmt = db.prepare('SELECT * FROM wishlist_items WHERE tenant_id = ? AND id = ?');
  const getWishByKeyStmt = db.prepare('SELECT * FROM wishlist_items WHERE tenant_id = ? AND norm_key = ?');

  function listWishlist(tenantId) {
    return toObjs(listWishStmt.all(tenantId)).map(hydrateWish);
  }

  function getWish(tenantId, wishId) {
    return hydrateWish(getWishStmt.get(tenantId, wishId));
  }

  function submitWish(tenantId, { title, artist = '', requester = '', note = '', voterTag = '' }) {
    const cleanTitle = clean(title, 60);
    if (!cleanTitle) return null;
    const cleanArtist = clean(artist, 40);
    const cleanReq = clean(requester, 20) || '现场观众';
    const cleanNote = clean(note, 80);
    const normKey = `${cleanTitle.toLowerCase()}::${cleanArtist.toLowerCase()}`;
    const now = Date.now();

    return withTx(db, () => {
      const existing = hydrateWish(getWishByKeyStmt.get(tenantId, normKey));
      if (existing) {
        const voters = Array.isArray(existing.voters) ? [...existing.voters] : [];
        let alreadyVoted = false;
        let votes = existing.votes || 0;
        if (voterTag && voters.includes(voterTag)) {
          alreadyVoted = true;
        } else {
          if (voterTag) voters.push(voterTag);
          votes += 1;
        }
        const notes = Array.isArray(existing.notes) ? [...existing.notes] : [];
        if (cleanNote || cleanReq) {
          notes.unshift({ requester: cleanReq, note: cleanNote, at: now });
        }
        const trimmedNotes = notes.slice(0, 10);
        const nextStatus = existing.status === 'dismissed' ? 'pending' : existing.status;

        db.prepare(`
          UPDATE wishlist_items SET
            votes = ?, voters_json = ?, notes_json = ?, status = ?, updated_at = ?
          WHERE tenant_id = ? AND id = ?
        `).run(votes, JSON.stringify(voters), JSON.stringify(trimmedNotes), nextStatus, now, tenantId, existing.id);

        return { wish: getWish(tenantId, existing.id), isNew: false, alreadyVoted };
      }

      const id = shortId('w');
      const voters = voterTag ? [voterTag] : [];
      const notes = cleanNote || cleanReq ? [{ requester: cleanReq, note: cleanNote, at: now }] : [];
      db.prepare(`
        INSERT INTO wishlist_items (
          id, tenant_id, norm_key, title, artist, votes, voters_json, notes_json, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'pending', ?, ?)
      `).run(id, tenantId, normKey, cleanTitle, cleanArtist, JSON.stringify(voters), JSON.stringify(notes), now, now);

      return { wish: getWish(tenantId, id), isNew: true, alreadyVoted: false };
    });
  }

  function updateWishStatus(tenantId, wishId, status) {
    if (!['pending', 'learning', 'learned', 'dismissed'].includes(status)) return null;
    const res = db.prepare(`
      UPDATE wishlist_items SET status = ?, updated_at = ? WHERE tenant_id = ? AND id = ?
    `).run(status, Date.now(), tenantId, wishId);
    if (!res.changes) return null;
    return getWish(tenantId, wishId);
  }

  function promoteWish(tenantId, wishId, body = {}) {
    return withTx(db, () => {
      const wish = getWish(tenantId, wishId);
      if (!wish) return null;

      const existing = toObj(getSongByTitleArtistStmt.get(tenantId, wish.title, wish.artist));
      let song;
      let createdSong = false;
      if (existing) {
        song = getSong(tenantId, existing.id);
      } else {
        const nextSort = Number(toObj(maxSortStmt.get(tenantId))?.max_sort ?? -1) + 1;
        const norm = normalizeSongInput({
          id: shortId('s'),
          title: clean(body.title || wish.title, 60),
          artist: clean(body.artist !== undefined ? body.artist : wish.artist, 40),
          tag: clean(body.tag || '流行', 12) || '流行',
          keyNote: clean(body.keyNote || '', 60),
          enabled: body.enabled !== false,
        });
        const now = Date.now();
        db.prepare(`
          INSERT INTO songs (
            id, tenant_id, title, artist, tag, key_note, bpm,
            chord_progression, lyrics, external_tab_url, enabled,
            sort_order, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, '', '', '', '', ?, ?, ?, ?)
        `).run(
          norm.id, tenantId, norm.title, norm.artist, norm.tag, norm.keyNote,
          norm.enabled ? 1 : 0, nextSort, now, now
        );
        song = getSong(tenantId, norm.id);
        createdSong = true;
      }

      const nextStatus = body.status === 'learned' ? 'learned' : 'learning';
      db.prepare('UPDATE wishlist_items SET status = ?, updated_at = ? WHERE tenant_id = ? AND id = ?')
        .run(nextStatus, Date.now(), tenantId, wishId);

      return { song, wish: getWish(tenantId, wishId), createdSong };
    });
  }

  function deleteWish(tenantId, wishId) {
    const res = db.prepare('DELETE FROM wishlist_items WHERE tenant_id = ? AND id = ?').run(tenantId, wishId);
    return Number(res.changes || 0) > 0;
  }

  return {
    listPublicSongs,
    listSongs,
    getSong,
    getEnabledSong,
    countSongs,
    createSong,
    updateSong,
    deleteSong,
    importSongs,
    getSheet,
    listSheetsForSong,
    addSheet,
    deleteSheet,
    getStorageUsageBytes,
    getTotalStorageUsageBytes,
    listWishlist,
    getWish,
    submitWish,
    updateWishStatus,
    promoteWish,
    deleteWish,
  };
}
