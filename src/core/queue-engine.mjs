// Pure Fair Round-Robin queue ordering and state projection helpers.
// Ported from v2.0.4 server.js preserving 100% behavioral parity.

export function orderedWaitingItems(queue, { fairQueue = true } = {}) {
  const list = Array.isArray(queue) ? queue : [];
  const waiting = list.filter((r) => r.status === 'waiting');
  const pinned = waiting
    .filter((r) => !!r.pinned)
    .sort((a, b) => (a.pinOrder || 0) - (b.pinOrder || 0) || (a.createdAt || 0) - (b.createdAt || 0));

  const unpinned = waiting.filter((r) => !r.pinned);
  if (!fairQueue) {
    unpinned.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    return [
      ...pinned.map((item) => ({ item, round: 0 })),
      ...unpinned.map((item) => ({ item, round: 1 })),
    ];
  }

  const playingItem = list.find((r) => r.status === 'playing');
  const playingClient = playingItem && playingItem.clientId ? playingItem.clientId : '';

  const byClient = new Map();
  const sortedByTime = [...unpinned].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const withRound = [];
  for (const item of sortedByTime) {
    const cid = item.clientId || ('anon_' + item.id);
    const seen = byClient.get(cid) || 0;
    const offset = cid === playingClient ? 1 : 0;
    const round = offset + seen;
    byClient.set(cid, seen + 1);
    withRound.push({ item, round });
  }
  withRound.sort((a, b) => a.round - b.round || (a.item.createdAt || 0) - (b.item.createdAt || 0));

  return [
    ...pinned.map((item) => ({ item, round: 0 })),
    ...withRound,
  ];
}

export function positionInfoMap(queue, opts = {}) {
  const ordered = orderedWaitingItems(queue, opts);
  const map = new Map();
  ordered.forEach((entry, idx) => {
    map.set(entry.item.id, { position: idx + 1, round: entry.round + 1 });
  });
  return { ordered, map };
}

export function positionOf(queue, id, opts = {}) {
  const { map } = positionInfoMap(queue, opts);
  const info = map.get(id);
  return info ? info.position : null;
}

export function nextTopPinOrder(queue) {
  const list = Array.isArray(queue) ? queue : [];
  const minCurrent = list.reduce(
    (min, r) => (r.pinned && typeof r.pinOrder === 'number' ? Math.min(min, r.pinOrder) : min),
    0
  );
  return minCurrent - 1;
}

export function resolveSongForQueueItem(songs, item) {
  if (!item || !Array.isArray(songs)) return null;
  if (item.songId) {
    const liveSong = songs.find((s) => s.id === item.songId);
    if (liveSong) return liveSong;
  }
  if (item.title) {
    const norm = item.title.trim().toLowerCase();
    const byTitle = songs.find((s) => (s.title || '').trim().toLowerCase() === norm);
    if (byTitle) return byTitle;
  }
  return null;
}

export function resolveKeyNote(songs, item) {
  const liveSong = resolveSongForQueueItem(songs, item);
  if (liveSong) return liveSong.keyNote || '';
  return (item && item.keyNote) || '';
}

export function buildPublicNowPlaying(queue, ownerTagFn) {
  const item = (Array.isArray(queue) ? queue : []).find((r) => r.status === 'playing');
  if (!item) return null;
  return {
    id: item.id,
    songId: item.songId || '',
    title: item.title,
    artist: item.artist || '',
    requester: item.nickname || '',
    nickname: item.nickname || '',
    note: item.message || '',
    message: item.message || '',
    ownerTag: item.ownerTag || (ownerTagFn ? ownerTagFn(item.clientId || '') : ''),
    startedAt: item.startedAt || item.createdAt || null,
  };
}

export function buildHostNowPlaying(queue, songs, ownerTagFn) {
  const item = (Array.isArray(queue) ? queue : []).find((r) => r.status === 'playing');
  if (!item) return null;
  const s = resolveSongForQueueItem(songs, item);
  return {
    id: item.id,
    songId: item.songId || '',
    title: item.title,
    artist: item.artist || '',
    keyNote: resolveKeyNote(songs, item),
    bpm: s ? (s.bpm || '') : '',
    hasStageContent: Boolean(s && (s.hasLyrics || s.lyrics || s.chordProgression || (s.sheets && s.sheets.length))),
    requester: item.nickname || '',
    nickname: item.nickname || '',
    note: item.message || '',
    message: item.message || '',
    ownerTag: item.ownerTag || (ownerTagFn ? ownerTagFn(item.clientId || '') : ''),
    startedAt: item.startedAt || item.createdAt || null,
  };
}

export function activeCountForClient(queue, clientId) {
  if (!clientId || !Array.isArray(queue)) return 0;
  return queue.filter(
    (r) => r.clientId === clientId && (r.status === 'waiting' || r.status === 'playing')
  ).length;
}

// Pre-computes shared room audience data ONCE per broadcast; caller attaches per-client mine/ownerTag.
export function buildSharedAudienceSnapshot({
  tenant,
  songs,
  queue,
  ownerTagFn,
  rentalState,
}) {
  const fairQueue = tenant.fairQueue !== false;
  const { ordered, map } = positionInfoMap(queue, { fairQueue });
  const publicQueue = ordered.map(({ item, round }, idx) => ({
    position: idx + 1,
    id: item.id,
    songId: item.songId || '',
    title: item.title,
    artist: item.artist || '',
    requester: item.nickname || '',
    nickname: item.nickname || '',
    note: item.message || '',
    message: item.message || '',
    ownerTag: item.ownerTag || (ownerTagFn ? ownerTagFn(item.clientId || '') : ''),
    createdAt: item.createdAt,
    pinned: Boolean(item.pinned),
    round: round + 1,
  }));

  const publicSongs = (Array.isArray(songs) ? songs : [])
    .filter((s) => s.enabled !== false)
    .map((s) => ({ id: s.id, title: s.title, artist: s.artist || '', tag: s.tag || '' }));

  const canAccept = Boolean(tenant.accepting) && (!rentalState || rentalState.canAcceptRequests);
  const publicSettings = {
    stageName: tenant.stageName || '',
    tipPrompt: tenant.tipPrompt || '',
    tipLinks: Array.isArray(tenant.tipLinks) ? tenant.tipLinks : [],
    maxPerUser: tenant.maxPerUser || 3,
    maxPending: tenant.maxPerUser || 3,
    fairQueue,
    defaultTheme: tenant.defaultTheme || 'light',
    locale: tenant.locale || 'zh',
    timezone: tenant.timezone || 'Asia/Shanghai',
  };

  return {
    shared: {
      type: 'state',
      slug: tenant.slug,
      accepting: canAccept,
      rentalStatus: rentalState ? rentalState.effectiveStatus : tenant.rentalStatus,
      nowPlaying: buildPublicNowPlaying(queue, ownerTagFn),
      queue: publicQueue,
      waitingCount: publicQueue.length,
      maxPerUser: publicSettings.maxPerUser,
      fairQueue,
      songs: publicSongs,
      hasTip: Boolean(tenant.hasTipQr),
      tipUpdatedAt: tenant.tipQrUpdatedAt || null,
      tipLinks: publicSettings.tipLinks,
      settings: publicSettings,
    },
    queue,
    positionMap: map,
  };
}

export function personalizeAudienceState(snapshot, clientId, ownerTagFn) {
  const { shared, queue, positionMap } = snapshot;
  const mine = (Array.isArray(queue) ? queue : [])
    .filter((r) => clientId && r.clientId === clientId && (r.status === 'waiting' || r.status === 'playing'))
    .map((r) => {
      const posInfo = positionMap.get(r.id);
      return {
        id: r.id,
        songId: r.songId || '',
        title: r.title,
        artist: r.artist || '',
        requester: r.nickname || '',
        note: r.message || '',
        status: r.status,
        position: posInfo ? posInfo.position : null,
      };
    })
    .sort((a, b) => {
      if (a.status === 'playing' && b.status !== 'playing') return -1;
      if (b.status === 'playing' && a.status !== 'playing') return 1;
      return (a.position || 999) - (b.position || 999);
    });

  return {
    ...shared,
    ownerTag: ownerTagFn ? ownerTagFn(clientId || '') : '',
    mine,
  };
}

export function buildHostState({
  tenant,
  songs,
  queue,
  wishlist,
  ownerTagFn,
  counts,
  version,
  uptimeSec,
  publicUrl,
  rentalState,
  quotaUsage,
}) {
  const fairQueue = tenant.fairQueue !== false;
  const { ordered, map } = positionInfoMap(queue, { fairQueue });
  const playingItem = queue.find((r) => r.status === 'playing');
  const finishedItems = queue
    .filter((r) => r.status === 'done' || r.status === 'skipped' || r.status === 'cancelled')
    .sort((a, b) => (b.finishedAt || b.createdAt || 0) - (a.finishedAt || a.createdAt || 0));

  const formatHostRow = (r) => {
    const s = resolveSongForQueueItem(songs, r);
    const posInfo = map.get(r.id);
    return {
      id: r.id,
      songId: r.songId || '',
      title: r.title,
      artist: r.artist || '',
      keyNote: resolveKeyNote(songs, r),
      bpm: s ? (s.bpm || '') : '',
      hasLyrics: Boolean(s && (s.hasLyrics || (s.lyrics && s.lyrics.length > 0))),
      sheetCount: s ? (typeof s.sheetCount === 'number' ? s.sheetCount : (Array.isArray(s.sheets) ? s.sheets.length : 0)) : 0,
      requester: r.nickname || '',
      nickname: r.nickname || '',
      note: r.message || '',
      message: r.message || '',
      status: r.status,
      pinned: Boolean(r.pinned),
      createdAt: r.createdAt,
      startedAt: r.startedAt || null,
      position: posInfo ? posInfo.position : null,
      round: posInfo ? posInfo.round : null,
    };
  };

  const hostQueue = [
    ...(playingItem ? [formatHostRow(playingItem)] : []),
    ...ordered.map((e) => formatHostRow(e.item)),
    ...finishedItems.map(formatHostRow),
  ];

  const enabledCount = songs.filter((s) => s.enabled !== false).length;
  const pendingWishes = (wishlist || []).filter((w) => w.status === 'pending').length;

  return {
    type: 'state',
    slug: tenant.slug,
    tenantId: tenant.id,
    accepting: Boolean(tenant.accepting),
    nowPlaying: buildHostNowPlaying(queue, songs, ownerTagFn),
    songs,
    queue: hostQueue,
    wishlist: wishlist || [],
    rental: rentalState || null,
    quota: quotaUsage || null,
    settings: {
      stageName: tenant.stageName || '',
      tipPrompt: tenant.tipPrompt || '',
      tipLinks: Array.isArray(tenant.tipLinks) ? tenant.tipLinks : [],
      maxPerUser: tenant.maxPerUser || 3,
      maxPending: tenant.maxPerUser || 3,
      fairQueue,
      defaultTheme: tenant.defaultTheme || 'light',
      locale: tenant.locale || 'zh',
      timezone: tenant.timezone || 'Asia/Shanghai',
      accepting: Boolean(tenant.accepting),
    },
    stats: {
      version: version || '3.0.0',
      uptimeSec: uptimeSec || 0,
      clients: counts ? counts.total : 0,
      audienceClients: counts ? counts.audienceClients : 0,
      hostClients: counts ? counts.hostClients : 0,
      songCount: songs.length,
      enabledSongCount: enabledCount,
      hiddenSongCount: songs.length - enabledCount,
      queueCount: queue.length,
      waitingCount: ordered.length,
      pendingWishCount: pendingWishes,
      hasTip: Boolean(tenant.hasTipQr),
      tipUpdatedAt: tenant.tipQrUpdatedAt || null,
      publicUrl: publicUrl || '',
    },
  };
}
