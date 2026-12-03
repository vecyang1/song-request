'use strict';

(function (global) {
  var STORAGE_KEY = 'sr_theme';
  var listeners = [];
  var stageDefault = 'dark';

  function savedOverride() {
    try {
      var v = global.localStorage.getItem(STORAGE_KEY);
      return v === 'light' || v === 'dark' ? v : '';
    } catch (_) {
      return '';
    }
  }

  function resolveEffective(mode) {
    if (mode === 'light' || mode === 'dark') return mode;
    if (mode === 'system') {
      try {
        if (global.matchMedia && global.matchMedia('(prefers-color-scheme: light)').matches) {
          return 'light';
        }
      } catch (_) {}
    }
    return 'dark';
  }

  function currentTheme() {
    var ov = savedOverride();
    if (ov) return ov;
    return resolveEffective(stageDefault);
  }

  function apply(theme) {
    var eff = theme === 'light' ? 'light' : 'dark';
    global.document.documentElement.setAttribute('data-theme', eff);
    for (var i = 0; i < listeners.length; i++) {
      listeners[i](eff);
    }
    return eff;
  }

  function setOverride(theme) {
    var eff = theme === 'light' ? 'light' : 'dark';
    try { global.localStorage.setItem(STORAGE_KEY, eff); } catch (_) {}
    return apply(eff);
  }

  function toggle() {
    return setOverride(currentTheme() === 'dark' ? 'light' : 'dark');
  }

  function applyStageDefault(mode) {
    if (mode === 'light' || mode === 'dark' || mode === 'system') {
      stageDefault = mode;
    }
    if (!savedOverride()) {
      apply(resolveEffective(stageDefault));
    }
  }

  function onChange(fn) {
    if (typeof fn === 'function') listeners.push(fn);
  }

  // Apply immediately before first paint to prevent theme flash
  apply(currentTheme());

  global.SR_THEME = {
    get: currentTheme,
    toggle: toggle,
    set: setOverride,
    applyStageDefault: applyStageDefault,
    onChange: onChange,
  };
})(window);
