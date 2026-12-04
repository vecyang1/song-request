'use strict';

(function (global) {
  var $ = function (id) { return global.document.getElementById(id); };
  var I18N = global.SR_I18N;
  var THEME = global.SR_THEME;
  var ANALYTICS = global.SR_ANALYTICS;

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast show';
    global.clearTimeout(toastTimer);
    toastTimer = global.setTimeout(function () { el.className = 'toast'; }, 2400);
  }

  function t(key) {
    return I18N && typeof I18N.t === 'function' ? I18N.t(key) : key;
  }

  function renderThemeToggle() {
    if (!THEME) return;
    var isDark = THEME.get() === 'dark';
    var sun = $('themeIconSun');
    var moon = $('themeIconMoon');
    var btn = $('themeBtn');
    if (sun) sun.toggleAttribute('hidden', !isDark);
    if (moon) moon.toggleAttribute('hidden', isDark);
    if (btn) btn.setAttribute('aria-label', t(isDark ? 'themeToggleLight' : 'themeToggleDark'));
  }

  function renderConsentState(snap) {
    var state = snap || (ANALYTICS && typeof ANALYTICS.getConsent === 'function' ? ANALYTICS.getConsent() : null);
    var statusPill = $('privStatusPill');
    var policyPill = $('privPolicyPill');
    var gpcPill = $('privGpcPill');

    if (statusPill) {
      if (state && state.analytics === 'granted') {
        statusPill.textContent = t('privacyStateGranted');
        statusPill.className = 'sr-status-tag sr-status-tag-ok';
      } else if (state && state.choice === 'denied') {
        statusPill.textContent = t('privacyStateDenied');
        statusPill.className = 'sr-status-tag sr-status-tag-closed';
      } else {
        statusPill.textContent = t('privacyStatePending');
        statusPill.className = 'sr-status-tag sr-status-tag-accent';
      }
    }

    if (policyPill) {
      var isOptOut = state && state.policyBranch === 'opt_out_permitted';
      policyPill.textContent = t(isOptOut ? 'privacyPolicyOptOut' : 'privacyPolicyOptIn');
      policyPill.className = 'sr-status-tag';
    }

    if (gpcPill) {
      var gpcOn = Boolean((state && state.gpc) || (global.navigator && global.navigator.globalPrivacyControl === true));
      gpcPill.textContent = t(gpcOn ? 'privacyGpcOn' : 'privacyGpcOff');
      gpcPill.className = gpcOn ? 'sr-status-tag sr-status-tag-accent' : 'sr-status-tag';
    }
  }

  function renderAll() {
    if (I18N && typeof I18N.applyDom === 'function') {
      I18N.applyDom('privacy');
      global.document.title = t('pageTitlePrivacy');
    }
    renderThemeToggle();
    renderConsentState();
  }

  if (THEME) {
    THEME.onChange(renderThemeToggle);
    var themeBtn = $('themeBtn');
    if (themeBtn) themeBtn.addEventListener('click', function () { THEME.toggle(); });
  }

  if (I18N && typeof I18N.bindSwitcher === 'function') {
    I18N.bindSwitcher(renderAll);
  }

  if (ANALYTICS && typeof ANALYTICS.onConsentChange === 'function') {
    ANALYTICS.onConsentChange(renderConsentState);
  }

  var allowBtn = $('privAllowBtn');
  if (allowBtn) {
    allowBtn.addEventListener('click', function () {
      if (ANALYTICS && typeof ANALYTICS.updateConsent === 'function') {
        renderConsentState(ANALYTICS.updateConsent('granted'));
      }
      toast(t('privacyToastSavedAllow'));
    });
  }

  var denyBtn = $('privDenyBtn');
  if (denyBtn) {
    denyBtn.addEventListener('click', function () {
      if (ANALYTICS && typeof ANALYTICS.updateConsent === 'function') {
        renderConsentState(ANALYTICS.updateConsent('denied'));
      }
      toast(t('privacyToastSavedDeny'));
    });
  }

  var resetBtn = $('privResetBtn');
  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      if (ANALYTICS && typeof ANALYTICS.resetConsent === 'function') {
        renderConsentState(ANALYTICS.resetConsent());
      }
      toast(t('privacyToastReset'));
    });
  }

  renderAll();
})(window);
