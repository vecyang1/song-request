import { toObj, toObjs, withTx } from '../index.mjs';
import { clean, shortId, timingSafeMatch } from '../../core/sanitize.mjs';
import { orderedWaitingItems, nextTopPinOrder } from '../../core/queue-engine.mjs';

function hydrateQueueItem(raw) {
  const row = toObj(raw);
  if (!row) return null;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    songId: row.song_id || '',
    title: row.title,
    artist: row.artist || '',
    keyNote: row.key_note || '',
    nickname: row.nickname || '',
    message: row.message || '',
    status: row.status,
    pinned: Boolean(row.pinned),
    pinOrder: Number(row.pin_order) || 0,
    clientId: row.client_id || '',
    ownerTag: row.owner_tag || '',
    createdAt: row.created_at,
    startedAt: row.started_at || null,
    finishedAt: row.finished_at || null,
  };
}

export function createQueueRepo(db) {
  const listStmt = db.prepare('SELECT * FROM queue_items WHERE tenant_id = ? ORDER BY created_at ASC, rowid ASC');
  const getStmt = db.prepare('SELECT * FROM queue_items WHERE tenant_id = ? AND id = ?');
  const activeClientStmt = db.prepare(`
    SELECT * FROM queue_items
    WHERE tenant_id = ? AND client_id = ? AND status IN ('waiting', 'playing')
    ORDER BY created_at ASC
  `);
  const activeCountStmt = db.prepare(`
    SELECT COUNT(*) AS count FROM queue_items
    WHERE tenant_id = ? AND client_id = ? AND status IN ('waiting', 'playing')
  `);

  function listQueue(tenantId) {
    return toObjs(listStmt.all(tenantId)).map(hydrateQueueItem);
  }

  function getItem(tenantId, id) {
    return hydrateQueueItem(getStmt.get(tenantId, id));
  }

  function activeItemsForClient(tenantId, clientId) {
    if (!clientId) return [];
    return toObjs(activeClientStmt.all(tenantId, clientId)).map(hydrateQueueItem);
  }

  function activeCountForClient(tenantId, clientId) {
    if (!clientId) return 0;
    const row = toObj(activeCountStmt.get(tenantId, clientId));
    return Number(row?.count || 0);
  }

  function enqueue(tenantId, {
    id = shortId('r'),
    songId = '',
    title,
    artist = '',
    keyNote = '',
    nickname = '现场观众',
    message = '',
    clientId = '',
    ownerTag = '',
    createdAt = Date.now(),
  }) {
    db.prepare(`
      INSERT INTO queue_items (
        id, tenant_id, song_id, title, artist, key_note,
        nickname, message, status, pinned, pin_order,
        client_id, owner_tag, created_at, started_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', 0, 0, ?, ?, ?, NULL, NULL)
    `).run(
      id,
      tenantId,
      songId || '',
      clean(title, 60),
      clean(artist, 40),
      clean(keyNote, 60),
      clean(nickname, 20) || '现场观众',
      clean(message, 60),
      clean(clientId, 64),
      clean(ownerTag, 24),
      createdAt
    );
    return getItem(tenantId, id);
  }

  function selfCancel(tenantId, id, clientId) {
    if (!clientId) return { ok: false, status: 403, code: 'forbidden' };
    return withTx(db, () => {
      const item = getItem(tenantId, id);
      if (!item) return { ok: false, status: 404, code: 'not_found' };
      if (!timingSafeMatch(item.clientId || '', clientId)) {
        return { ok: false, status: 403, code: 'forbidden' };
      }
      if (item.status !== 'waiting') {
        return { ok: false, status: 409, code: 'cannot_cancel_playing' };
      }
      db.prepare('DELETE FROM queue_items WHERE tenant_id = ? AND id = ?').run(tenantId, id);
      return { ok: true, status: 200, item };
    });
  }

  function finishNext(tenantId, { explicitId = '', fairQueue = true, now = Date.now() } = {}) {
    return withTx(db, () => {
      const queue = listQueue(tenantId);
      // Capture #1 waiting BEFORE mutating playing status to preserve Fair Round-Robin playing offset.
      const nextEntry = orderedWaitingItems(queue, { fairQueue })[0] || null;
      const cur = explicitId
        ? queue.find((r) => r.id === explicitId)
        : queue.find((r) => r.status === 'playing');

      let finished = null;
      if (cur && cur.status === 'playing') {
        db.prepare(`
          UPDATE queue_items SET status = 'done', finished_at = ?
          WHERE tenant_id = ? AND id = ?
        `).run(now, tenantId, cur.id);
        finished = getItem(tenantId, cur.id);
      }

      let promoted = null;
      if (nextEntry) {
        db.prepare(`
          UPDATE queue_items SET status = 'playing', pinned = 0, started_at = ?
          WHERE tenant_id = ? AND id = ?
        `).run(now, tenantId, nextEntry.item.id);
        promoted = getItem(tenantId, nextEntry.item.id);
      }

      return { ok: true, finished, promoted };
    });
  }

  function applyAction(tenantId, id, action, { fairQueue = true, now = Date.now() } = {}) {
    if (action === 'finish_next') {
      return finishNext(tenantId, { explicitId: id, fairQueue, now });
    }

    return withTx(db, () => {
      const queue = listQueue(tenantId);
      const item = queue.find((r) => r.id === id);
      if (!item) return { ok: false };

      if (action === 'play') {
        db.prepare(`
          UPDATE queue_items SET status = 'done', finished_at = ?
          WHERE tenant_id = ? AND status = 'playing' AND id != ?
        `).run(now, tenantId, id);
        db.prepare(`
          UPDATE queue_items SET status = 'playing', pinned = 0, started_at = ?
          WHERE tenant_id = ? AND id = ?
        `).run(now, tenantId, id);
        return { ok: true, item: getItem(tenantId, id) };
      }

      if (action === 'done') {
        db.prepare(`
          UPDATE queue_items SET status = 'done', finished_at = ?
          WHERE tenant_id = ? AND id = ?
        `).run(now, tenantId, id);
        return { ok: true, item: getItem(tenantId, id) };
      }

      if (action === 'cancel') {
        db.prepare(`
          UPDATE queue_items SET status = 'cancelled', pinned = 0, finished_at = ?
          WHERE tenant_id = ? AND id = ?
        `).run(now, tenantId, id);
        return { ok: true, item: getItem(tenantId, id) };
      }

      if (action === 'skip') {
        db.prepare(`
          UPDATE queue_items SET status = 'skipped', pinned = 0, finished_at = ?
          WHERE tenant_id = ? AND id = ?
        `).run(now, tenantId, id);
        return { ok: true, item: getItem(tenantId, id) };
      }

      if (action === 'requeue') {
        const wasPlaying = item.status === 'playing';
        if (wasPlaying) {
          const nextOrder = nextTopPinOrder(queue);
          db.prepare(`
            UPDATE queue_items SET status = 'waiting', pinned = 1, pin_order = ?
            WHERE tenant_id = ? AND id = ?
          `).run(nextOrder, tenantId, id);
        } else {
          db.prepare(`
            UPDATE queue_items SET status = 'waiting', pinned = 0
            WHERE tenant_id = ? AND id = ?
          `).run(tenantId, id);
        }
        return { ok: true, item: getItem(tenantId, id) };
      }

      if (action === 'remove') {
        db.prepare('DELETE FROM queue_items WHERE tenant_id = ? AND id = ?').run(tenantId, id);
        return { ok: true, item };
      }

      if (action === 'top') {
        if (item.status !== 'waiting') return { ok: false };
        const nextOrder = nextTopPinOrder(queue);
        db.prepare(`
          UPDATE queue_items SET pinned = 1, pin_order = ?
          WHERE tenant_id = ? AND id = ?
        `).run(nextOrder, tenantId, id);
        return { ok: true, item: getItem(tenantId, id) };
      }

      return { ok: false };
    });
  }

  function clearDone(tenantId) {
    db.prepare(`
      DELETE FROM queue_items
      WHERE tenant_id = ? AND status NOT IN ('waiting', 'playing')
    `).run(tenantId);
    return true;
  }

  function clearAll(tenantId) {
    db.prepare('DELETE FROM queue_items WHERE tenant_id = ?').run(tenantId);
    return true;
  }

  return {
    listQueue,
    getItem,
    activeItemsForClient,
    activeCountForClient,
    enqueue,
    selfCancel,
    finishNext,
    applyAction,
    clearDone,
    clearAll,
  };
}
