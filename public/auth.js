'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };
  var I18N = window.SR_I18N;
  var THEME = window.SR_THEME;

  var activeMode = 'login'; // 'login' | 'register' | 'reset'
  var activeMethod = 'password'; // 'password' | 'otp'
  var resetToken = '';
  var otpCooldown = 0;
  var otpTimer = null;
  var signedInEmail = '';

  function lookupExtra(key) {
    var lang = I18N ? I18N.getLang() : 'zh';
    var q = window.__SR_I18N_QUEUE;
    if (Array.isArray(q)) {
      for (var i = q.length - 1; i >= 0; i--) {
        if (q[i][lang] && q[i][lang][key] !== undefined) return q[i][lang][key];
        if (q[i].zh && q[i].zh[key] !== undefined) return q[i].zh[key];
      }
    }
    return null;
  }

  function tr(key, vars) {
    var raw = I18N ? I18N.t(key, vars) : key;
    if (raw === key) {
      var alt = lookupExtra(key);
      if (alt !== null) {
        raw = String(alt).replace(/\{(\w+)\}/g, function (_, k) {
          return vars && vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : '';
        });
      }
    }
    return raw;
  }

  function renderThemeToggle() {
    if (!THEME) return;
    var isDark = THEME.get() === 'dark';
    var sun = $('themeIconSun');
    var moon = $('themeIconMoon');
    if (sun) sun.toggleAttribute('hidden', !isDark);
    if (moon) moon.toggleAttribute('hidden', isDark);
    var btn = $('themeBtn');
    if (btn) btn.setAttribute('aria-label', tr(isDark ? 'themeToggleLight' : 'themeToggleDark'));
  }

  function safeNextUrl() {
    try {
      var params = new URLSearchParams(window.location.search);
      var raw = (params.get('next') || '').trim();
      if (
        raw &&
        raw.charAt(0) === '/' &&
        raw.indexOf('//') !== 0 &&
        raw.indexOf('\\') === -1 &&
        !/^\/[a-z]+:/i.test(raw)
      ) {
        return raw;
      }
    } catch (_) {}
    return '/app';
  }

  function readStateFromUrl() {
    var params = new URLSearchParams(window.location.search);
    var tok = (params.get('token') || '').trim();
    var m = (params.get('mode') || '').toLowerCase();
    var meth = (params.get('method') || '').toLowerCase();

    resetToken = tok;
    if (tok) {
      activeMode = 'reset';
    } else if (m === 'login' || m === 'register' || m === 'reset') {
      activeMode = m;
    } else if (window.location.pathname === '/register') {
      activeMode = 'register';
    } else {
      activeMode = 'login';
    }

    activeMethod = meth === 'otp' ? 'otp' : 'password';
  }

  function syncUrl(push) {
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('mode', activeMode);
      if (activeMode === 'login') {
        u.searchParams.set('method', activeMethod);
      } else {
        u.searchParams.delete('method');
      }
      if (activeMode !== 'reset') {
        u.searchParams.delete('token');
        resetToken = '';
      }
      var nextUrl = u.pathname + u.search + u.hash;
      if (push) window.history.pushState({ mode: activeMode, method: activeMethod }, '', nextUrl);
      else window.history.replaceState({ mode: activeMode, method: activeMethod }, '', nextUrl);
    } catch (_) {}
  }

  function showAlert(msg, kind) {
    var box = $('authAlert');
    if (!box) return;
    if (!msg) {
      box.hidden = true;
      box.textContent = '';
      box.className = 'auth-status-banner';
      return;
    }
    box.hidden = false;
    box.textContent = msg;
    box.className = 'auth-status-banner ' + (kind === 'ok' ? 'is-ok' : kind === 'warn' ? 'is-warn' : 'is-error');
  }

  function mapAuthError(res, data) {
    var code = String((data && (data.code || data.error || data.errorCode)) || '').toUpperCase();
    if (res && res.status === 429) return tr('authErrTooMany');
    if (code.indexOf('TOO_MANY') !== -1 || code.indexOf('RATE') !== -1) return tr('authErrTooMany');
    if (code.indexOf('INVALID_EMAIL_OR_PASSWORD') !== -1 || code.indexOf('INVALID_PASSWORD') !== -1 || code.indexOf('CREDENTIAL') !== -1) {
      return tr('authErrInvalidCreds');
    }
    if (code.indexOf('USER_ALREADY_EXISTS') !== -1 || code.indexOf('EMAIL_ALREADY') !== -1) {
      return tr('authErrUserExists');
    }
    if (code.indexOf('PASSWORD_TOO_SHORT') !== -1) return tr('authErrPasswordShort');
    if (code.indexOf('INVALID_EMAIL') !== -1) return tr('authErrEmailInvalid');
    if (code.indexOf('OTP') !== -1) return tr('authErrOtpExpired');
    if (code.indexOf('TOKEN') !== -1) return tr('authErrTokenExpired');
    if (res && res.status === 401) return tr('authErrInvalidCreds');
    return tr('authErrGeneric');
  }

  function postJson(url, body) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { ok: res.ok, status: res.status, data: data };
      });
    });
  }

  function updateOtpButton() {
    var btn = $('sendOtpBtn');
    if (!btn) return;
    if (otpCooldown > 0) {
      btn.disabled = true;
      btn.textContent = tr('btnSendOtpWait', { n: otpCooldown });
    } else {
      btn.disabled = false;
      btn.textContent = tr('btnSendOtp');
    }
  }

  function startOtpCooldown(sec) {
    otpCooldown = sec;
    updateOtpButton();
    clearInterval(otpTimer);
    otpTimer = setInterval(function () {
      otpCooldown -= 1;
      if (otpCooldown <= 0) {
        otpCooldown = 0;
        clearInterval(otpTimer);
      }
      updateOtpButton();
    }, 1000);
  }

  function renderView() {
    var modeTabs = $('authModeTabs');
    if (modeTabs) modeTabs.hidden = activeMode === 'reset';

    var mBtns = document.querySelectorAll('#authModeTabs .tab');
    for (var i = 0; i < mBtns.length; i++) {
      var act = mBtns[i].getAttribute('data-mode') === activeMode;
      mBtns[i].classList.toggle('active', act);
      mBtns[i].setAttribute('aria-selected', act ? 'true' : 'false');
    }

    // Quiet inline method toggle: show only the alternate sign-in method link underneath the active form
    var methBtns = document.querySelectorAll('#loginMethodTabs [data-method]');
    for (var j = 0; j < methBtns.length; j++) {
      var mAct = methBtns[j].getAttribute('data-method') === activeMethod;
      methBtns[j].hidden = mAct;
    }

    $('paneLogin').hidden = activeMode !== 'login';
    $('paneRegister').hidden = activeMode !== 'register';
    $('paneReset').hidden = activeMode !== 'reset';

    $('loginPasswordForm').hidden = activeMethod !== 'password';
    $('loginOtpForm').hidden = activeMethod !== 'otp';

    $('resetRequestForm').hidden = Boolean(resetToken);
    $('resetConfirmForm').hidden = !resetToken;

    if (activeMode === 'register') {
      $('authHeading').textContent = tr('authTitleRegister');
      $('authSubheading').textContent = tr('authSubRegister');
      document.title = tr('authPageTitleRegister');
    } else if (activeMode === 'reset') {
      $('authHeading').textContent = tr(resetToken ? 'authTitleResetConfirm' : 'authTitleReset');
      $('authSubheading').textContent = tr(resetToken ? 'authSubResetConfirm' : 'authSubReset');
      document.title = tr('authPageTitleReset');
    } else {
      $('authHeading').textContent = tr('authTitleLogin');
      $('authSubheading').textContent = tr('authSubLogin');
      document.title = tr('authPageTitleLogin');
    }

    if (signedInEmail) {
      $('signedInBanner').hidden = false;
      $('signedInText').textContent = tr('authAlreadySignedIn', { email: signedInEmail });
      $('signedInGoBtn').href = safeNextUrl();
    } else {
      $('signedInBanner').hidden = true;
    }

    updateOtpButton();
  }

  function applyI18n() {
    if (I18N && typeof I18N.applyDom === 'function') {
      I18N.applyDom('auth');
    }
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].textContent = tr(nodes[i].getAttribute('data-i18n'));
    }
    var phs = document.querySelectorAll('[data-i18n-placeholder]');
    for (var j = 0; j < phs.length; j++) {
      phs[j].setAttribute('placeholder', tr(phs[j].getAttribute('data-i18n-placeholder')));
    }
    renderThemeToggle();
    renderView();
  }

  function setMode(next, push) {
    activeMode = next;
    if (next !== 'reset') resetToken = '';
    showAlert('', '');
    if (push !== null) syncUrl(!!push);
    renderView();
  }

  function setMethod(next, push) {
    activeMethod = next === 'otp' ? 'otp' : 'password';
    showAlert('', '');
    if (push !== null) syncUrl(!!push);
    renderView();
  }

  function isValidEmail(v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  }

  function checkExistingSession() {
    if (resetToken) return;
    fetch('/api/auth/get-session', { credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) return null;
        return res.json().catch(function () { return null; });
      })
      .then(function (data) {
        var u = data && data.user;
        if (u && u.email) {
          signedInEmail = u.email;
          renderView();
        }
      })
      .catch(function () {});
  }

  // Event bindings
  var modeBtns = document.querySelectorAll('#authModeTabs .tab');
  for (var i = 0; i < modeBtns.length; i++) {
    (function (btn) {
      btn.addEventListener('click', function () {
        setMode(btn.getAttribute('data-mode'), true);
      });
    })(modeBtns[i]);
  }

  var methodBtns = document.querySelectorAll('#loginMethodTabs [data-method]');
  for (var j = 0; j < methodBtns.length; j++) {
    (function (btn) {
      btn.addEventListener('click', function () {
        setMethod(btn.getAttribute('data-method'), true);
      });
    })(methodBtns[j]);
  }

  $('openResetBtn').addEventListener('click', function () { setMode('reset', true); });
  $('backToLoginBtn').addEventListener('click', function () { setMode('login', true); });

  $('signedInSwitchBtn').addEventListener('click', function () {
    postJson('/api/auth/sign-out', {})
      .catch(function () {})
      .finally(function () {
        signedInEmail = '';
        renderView();
      });
  });

  // Login: Email + Password
  $('loginPasswordForm').addEventListener('submit', function (e) {
    e.preventDefault();
    showAlert('', '');
    if ($('loginHp').value.trim()) {
      showAlert(tr('authErrBlocked'), 'err');
      return;
    }
    var email = $('loginEmail').value.trim();
    var password = $('loginPassword').value;
    if (!email || !password) {
      showAlert(tr('authErrRequired'), 'err');
      return;
    }
    if (!isValidEmail(email)) {
      showAlert(tr('authErrEmailInvalid'), 'err');
      return;
    }
    var btn = $('loginPasswordSubmit');
    btn.disabled = true;
    postJson('/api/auth/sign-in/email', { email: email, password: password })
      .then(function (r) {
        if (!r.ok) {
          showAlert(mapAuthError(r, r.data), 'err');
          return;
        }
        window.location.assign(safeNextUrl());
      })
      .catch(function () {
        showAlert(tr('authErrNetwork'), 'err');
      })
      .finally(function () {
        btn.disabled = false;
      });
  });

  // Login: Send OTP
  $('sendOtpBtn').addEventListener('click', function () {
    showAlert('', '');
    if ($('otpHp').value.trim()) {
      showAlert(tr('authErrBlocked'), 'err');
      return;
    }
    var email = $('otpEmail').value.trim();
    if (!isValidEmail(email)) {
      showAlert(tr('authErrEmailInvalid'), 'err');
      return;
    }
    var btn = $('sendOtpBtn');
    btn.disabled = true;
    postJson('/api/auth/email-otp/send-verification-otp', { email: email, type: 'sign-in' })
      .then(function (r) {
        if (!r.ok) {
          showAlert(mapAuthError(r, r.data), 'err');
          btn.disabled = false;
          return;
        }
        $('otpSpamHint').hidden = false;
        showAlert(tr('authOtpSent'), 'ok');
        startOtpCooldown(60);
      })
      .catch(function () {
        showAlert(tr('authErrNetwork'), 'err');
        btn.disabled = false;
      });
  });

  // Login: Verify OTP
  $('loginOtpForm').addEventListener('submit', function (e) {
    e.preventDefault();
    showAlert('', '');
    if ($('otpHp').value.trim()) {
      showAlert(tr('authErrBlocked'), 'err');
      return;
    }
    var email = $('otpEmail').value.trim();
    var otp = $('otpCode').value.trim();
    if (!isValidEmail(email)) {
      showAlert(tr('authErrEmailInvalid'), 'err');
      return;
    }
    if (!/^\d{6}$/.test(otp)) {
      showAlert(tr('authErrOtpInvalid'), 'err');
      return;
    }
    var btn = $('loginOtpSubmit');
    btn.disabled = true;
    postJson('/api/auth/sign-in/email-otp', { email: email, otp: otp })
      .then(function (r) {
        if (!r.ok) {
          showAlert(mapAuthError(r, r.data), 'err');
          return;
        }
        window.location.assign(safeNextUrl());
      })
      .catch(function () {
        showAlert(tr('authErrNetwork'), 'err');
      })
      .finally(function () {
        btn.disabled = false;
      });
  });

  // Register: Email + Password + Name
  $('registerForm').addEventListener('submit', function (e) {
    e.preventDefault();
    showAlert('', '');
    if ($('regHp').value.trim()) {
      showAlert(tr('authErrBlocked'), 'err');
      return;
    }
    var name = $('regName').value.trim();
    var email = $('regEmail').value.trim();
    var password = $('regPassword').value;
    if (!name || !email || !password) {
      showAlert(tr('authErrRequired'), 'err');
      return;
    }
    if (!isValidEmail(email)) {
      showAlert(tr('authErrEmailInvalid'), 'err');
      return;
    }
    if (password.length < 8) {
      showAlert(tr('authErrPasswordShort'), 'err');
      return;
    }
    var btn = $('regSubmit');
    btn.disabled = true;
    postJson('/api/auth/sign-up/email', { email: email, password: password, name: name })
      .then(function (r) {
        if (!r.ok) {
          showAlert(mapAuthError(r, r.data), 'err');
          return;
        }
        window.location.assign(safeNextUrl());
      })
      .catch(function () {
        showAlert(tr('authErrNetwork'), 'err');
      })
      .finally(function () {
        btn.disabled = false;
      });
  });

  // Reset Password: Request Link
  $('resetRequestForm').addEventListener('submit', function (e) {
    e.preventDefault();
    showAlert('', '');
    if ($('resetHp').value.trim()) {
      showAlert(tr('authErrBlocked'), 'err');
      return;
    }
    var email = $('resetEmail').value.trim();
    if (!isValidEmail(email)) {
      showAlert(tr('authErrEmailInvalid'), 'err');
      return;
    }
    var btn = $('resetRequestSubmit');
    btn.disabled = true;
    var redirectTo = window.location.origin + '/login?mode=reset';
    postJson('/api/auth/request-password-reset', { email: email, redirectTo: redirectTo })
      .then(function (r) {
        if (!r.ok) {
          showAlert(mapAuthError(r, r.data), 'err');
          return;
        }
        $('resetSpamHint').hidden = false;
        showAlert(tr('authResetSent'), 'ok');
      })
      .catch(function () {
        showAlert(tr('authErrNetwork'), 'err');
      })
      .finally(function () {
        btn.disabled = false;
      });
  });

  // Reset Password: Confirm Token + New Password
  $('resetConfirmForm').addEventListener('submit', function (e) {
    e.preventDefault();
    showAlert('', '');
    var np = $('resetNewPass').value;
    var cp = $('resetConfirmPass').value;
    if (!np || np.length < 8) {
      showAlert(tr('authErrPasswordShort'), 'err');
      return;
    }
    if (np !== cp) {
      showAlert(tr('authErrPasswordMismatch'), 'err');
      return;
    }
    var btn = $('resetConfirmSubmit');
    btn.disabled = true;
    postJson('/api/auth/reset-password', { token: resetToken, newPassword: np })
      .then(function (r) {
        if (!r.ok) {
          showAlert(mapAuthError(r, r.data), 'err');
          return;
        }
        resetToken = '';
        $('resetNewPass').value = '';
        $('resetConfirmPass').value = '';
        activeMode = 'login';
        syncUrl(false);
        renderView();
        showAlert(tr('authResetSuccess'), 'ok');
      })
      .catch(function () {
        showAlert(tr('authErrNetwork'), 'err');
      })
      .finally(function () {
        btn.disabled = false;
      });
  });

  var themeBtn = $('themeBtn');
  if (themeBtn && THEME) {
    themeBtn.addEventListener('click', function () { THEME.toggle(); });
    THEME.onChange(renderThemeToggle);
  }

  if (I18N && typeof I18N.bindSwitcher === 'function') {
    I18N.bindSwitcher(applyI18n);
  }

  function hydrateStateFromUrl() {
    var params = new URLSearchParams(window.location.search);
    readStateFromUrl();
    if (params.get('mode') === 'reset' && !resetToken) activeMode = 'reset';
    showAlert('', '');
    renderView();
  }

  window.addEventListener('popstate', function () {
    hydrateStateFromUrl();
  });

  readStateFromUrl();
  applyI18n();
  checkExistingSession();
})();
