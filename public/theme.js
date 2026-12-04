'use strict';

(function (global) {
  var STORAGE_KEY = 'sr_theme_v2';
  var listeners = [];
  var stageDefault = 'light';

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
        if (global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches) {
          return 'dark';
        }
      } catch (_) {}
    }
    return 'light';
  }

  function currentTheme() {
    var ov = savedOverride();
    if (ov) return ov;
    return resolveEffective(stageDefault);
  }

  function apply(theme, suppressTransition) {
    var eff = theme === 'dark' ? 'dark' : 'light';
    var root = global.document.documentElement;
    if (suppressTransition) {
      root.setAttribute('data-theme-switching', '1');
    }
    root.setAttribute('data-theme', eff);
    if (suppressTransition) {
      void root.offsetHeight;
      var clearSwitch = function () { root.removeAttribute('data-theme-switching'); };
      if (typeof global.requestAnimationFrame === 'function') {
        global.requestAnimationFrame(clearSwitch);
      } else {
        setTimeout(clearSwitch, 0);
      }
    }
    for (var i = 0; i < listeners.length; i++) {
      listeners[i](eff);
    }
    return eff;
  }

  function setOverride(theme) {
    var eff = theme === 'dark' ? 'dark' : 'light';
    try { global.localStorage.setItem(STORAGE_KEY, eff); } catch (_) {}
    return apply(eff, true);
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
