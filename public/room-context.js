'use strict';

(function (global) {
  function readMeta(name) {
    try {
      var el = global.document && global.document.querySelector('meta[name="' + name + '"]');
      return el ? String(el.getAttribute('content') || '').trim() : '';
    } catch (_) {
      return '';
    }
  }

  function detectSlugFromPath() {
    try {
      var m = String(global.location.pathname || '').match(/^\/r\/([^/]+)/);
      if (m && m[1]) return decodeURIComponent(m[1]).trim().toLowerCase();
    } catch (_) {}
    return '';
  }

  var pathSlug = detectSlugFromPath();
  var metaSlug = readMeta('sr-room-slug');
  var metaMode = readMeta('sr-room-mode');
  var slug = metaSlug || pathSlug || '';
  var isScopedPath = Boolean(pathSlug);
  var isDefault = metaMode === 'default' || (!isScopedPath && metaMode !== 'scoped');

  var apiBase = isDefault || !slug
    ? '/api'
    : '/api/r/' + encodeURIComponent(slug);

  function api(subpath) {
    var cleanSub = String(subpath || '');
    if (!cleanSub) return apiBase;
    return apiBase + (cleanSub.charAt(0) === '/' ? cleanSub : '/' + cleanSub);
  }

  var tipUrl = isDefault || !slug
    ? '/tip.png'
    : apiBase + '/tip.img';

  var audienceUrl = isDefault || !slug
    ? '/'
    : '/r/' + encodeURIComponent(slug);

  var hostUrl = isDefault || !slug
    ? '/host'
    : '/r/' + encodeURIComponent(slug) + '/host';

  function storageKey(baseKey) {
    if (!slug || isDefault) return baseKey;
    return baseKey + ':' + slug;
  }

  global.SR_ROOM = {
    slug: slug,
    isDefault: isDefault,
    apiBase: apiBase,
    api: api,
    tipUrl: tipUrl,
    audienceUrl: audienceUrl,
    hostUrl: hostUrl,
    storageKey: storageKey,
  };
})(window);
