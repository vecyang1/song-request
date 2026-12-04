// Tier 1 (Auth/OTP/Reset) non-blocking JMAP transactional mailer + Tier 2 async ops webhook.
// Zero external mail libraries; uses Web Standard fetch with strict 5,000ms AbortController timeouts.
// Supports direct JMAP Bearer token OR Stalwart OAuth2 PKCE username+password, plus in-memory test outbox.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { clean, normalizeEmail, normalizeLocale } from '../core/sanitize.mjs';

export const DEFAULT_MAIL_TIMEOUT_MS = 5000;
const JMAP_USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission'];
const STALWART_CLIENT_ID = 'stalwart-webui';
const STALWART_SCOPE = 'openid offline_access urn:ietf:params:oauth:scope:mail';
const MAX_TEST_OUTBOX = 200;

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function createPkcePair() {
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function resolveMailSettings(config, env = process.env) {
  const m = config?.mail || {};
  const mode = clean(String(m.mode || env.MAIL_MODE || ''), 32).toLowerCase() || (config?.isProd ? 'jmap' : 'test');
  const from = normalizeEmail(m.from || env.MAIL_FROM || m.jmapUsername || env.JMAP_USERNAME || '');
  const fromName = clean(String(m.fromName || env.MAIL_FROM_NAME || 'Song Request'), 64) || 'Song Request';
  const jmapSessionUrl = clean(String(m.jmapSessionUrl || env.MAIL_JMAP_SESSION_URL || env.JMAP_SESSION_URL || ''), 256);
  const jmapToken = clean(String(m.jmapToken || env.MAIL_JMAP_TOKEN || ''), 512);
  const jmapUsername = clean(String(m.jmapUsername || env.JMAP_USERNAME || from || ''), 128).toLowerCase();
  const jmapPassword = clean(String(m.jmapPassword || env.JMAP_PASSWORD || ''), 256);
  const notifyWebhookUrl = clean(String(m.notifyWebhookUrl || env.NOTIFY_WEBHOOK_URL || ''), 256);
  const notifyWebhookHeader = clean(String(m.notifyWebhookHeader || env.NOTIFY_WEBHOOK_HEADER || 'X-Gateway-Secret'), 64) || 'X-Gateway-Secret';
  const notifyWebhookSecret = clean(String(m.notifyWebhookSecret || env.NOTIFY_WEBHOOK_SECRET || ''), 256);

  const hasDirectBearer = Boolean(jmapSessionUrl && jmapToken && from);
  const hasPkceCreds = Boolean(jmapSessionUrl && jmapUsername && jmapPassword && from);
  const jmapConfigured = hasDirectBearer || hasPkceCreds;

  return {
    mode,
    from,
    fromName,
    jmapSessionUrl,
    jmapToken,
    jmapUsername,
    jmapPassword,
    jmapConfigured,
    hasDirectBearer,
    notifyWebhookUrl,
    notifyWebhookHeader,
    notifyWebhookSecret,
  };
}

function deriveStalwartEndpoints(sessionUrl) {
  const u = new URL(sessionUrl);
  const origin = u.origin;
  const authOrigin = origin.replace(/^https:\/\/api\./i, 'https://my.');
  return {
    auth: `${authOrigin}/api/auth`,
    redirectUri: `${authOrigin}/account/oauth/callback`,
    token: `${origin}/auth/token`,
    session: sessionUrl.endsWith('/.well-known/jmap') || sessionUrl.endsWith('/jmap/session')
      ? sessionUrl
      : `${origin}/jmap/session`,
  };
}

function jmapResult(responses, name, callId) {
  const hit = (responses || []).find((entry) => Array.isArray(entry) && entry[2] === callId);
  if (!hit) throw new Error(`jmap_missing_${name}`);
  if (hit[0] === 'error') throw new Error(`jmap_${hit[1]?.type || 'unknown'}`);
  return hit[1];
}

function defaultLog(event, fields) {
  console.info(JSON.stringify({ ts: new Date().toISOString(), service: 'song-request', event, ...fields }));
}

export function buildPasswordResetTemplate({ appName = 'Song Request', email, url, locale = 'zh', ttlMinutes = 60 }) {
  const lang = normalizeLocale(locale, 'zh');
  const brand = clean(appName, 48) || 'Song Request';
  if (lang === 'en') {
    return {
      subject: `Reset your ${brand} password`,
      text: [
        'Hello,',
        '',
        `We received a password reset request for ${email}.`,
        `Open the link below within ${ttlMinutes} minutes to set a new password (single use):`,
        '',
        url,
        '',
        'All active sessions will be signed out after the password changes.',
        'If you did not request this, ignore this email.',
      ].join('\n'),
    };
  }
  if (lang === 'ja') {
    return {
      subject: `${brand} パスワード再設定のご案内`,
      text: [
        'こんにちは。',
        '',
        `${email} のパスワード再設定リクエストを受け付けました。`,
        `${ttlMinutes} 分以内に以下のリンクを開いて新しいパスワードを設定してください（1回限り有効）：`,
        '',
        url,
        '',
        '変更後はすべての端末で再ログインが必要になります。',
        '心当たりがない場合はこのメールを破棄してください。',
      ].join('\n'),
    };
  }
  return {
    subject: `重置 ${brand} 登录密码`,
    text: [
      '你好：',
      '',
      `已收到 ${email} 的密码重置申请。`,
      `打开下方链接设置新密码，链接 ${ttlMinutes} 分钟内有效且仅可使用一次：`,
      '',
      url,
      '',
      '设置新密码后，账号在所有设备上的会话都会退出。',
      '如果不是本人操作，忽略这封邮件即可。',
    ].join('\n'),
  };
}

export function buildEmailOtpTemplate({ appName = 'Song Request', otp, type = 'sign-in', locale = 'zh', ttlMinutes = 10 }) {
  const lang = normalizeLocale(locale, 'zh');
  const brand = clean(appName, 48) || 'Song Request';
  const code = clean(String(otp || ''), 16);
  if (lang === 'en') {
    const purpose = type === 'forget-password' ? 'password reset' : 'sign-in';
    return {
      subject: `${code} is your ${brand} verification code`,
      text: [
        'Hello,',
        '',
        `Your ${brand} ${purpose} code is: ${code}`,
        `It expires in ${ttlMinutes} minutes.`,
        '',
        'If you did not request this code, ignore this email.',
      ].join('\n'),
    };
  }
  if (lang === 'ja') {
    return {
      subject: `${brand} 認証コード：${code}`,
      text: [
        'こんにちは。',
        '',
        `${brand} の認証コードは ${code} です。`,
        `有効期限は ${ttlMinutes} 分です。`,
        '',
        '心当たりがない場合はこのメールを破棄してください。',
      ].join('\n'),
    };
  }
  return {
    subject: `${brand} 验证码：${code}`,
    text: [
      '你好：',
      '',
      `你的 ${brand} 验证码为：${code}`,
      `验证码 ${ttlMinutes} 分钟内有效，不要向他人泄露。`,
      '',
      '如果不是本人操作，忽略这封邮件即可。',
    ].join('\n'),
  };
}

export function buildRentalReceiptTemplate({ appName = 'Song Request', stageName, tenantSlug, planName, expiresAt, locale = 'zh' }) {
  const lang = normalizeLocale(locale, 'zh');
  const brand = clean(appName, 48) || 'Song Request';
  const roomLabel = clean(stageName || tenantSlug || '', 60);
  const expText = expiresAt ? new Date(expiresAt).toISOString().slice(0, 10) : (lang === 'en' ? 'Lifetime' : lang === 'ja' ? '無期限' : '永久有效');
  if (lang === 'en') {
    return {
      subject: `${brand} pass activated for ${roomLabel}`,
      text: [
        'Hello,',
        '',
        `Your room "${roomLabel}" (/r/${tenantSlug}) is now active on ${planName}.`,
        `Valid until: ${expText}`,
        '',
        'Manage your room and export songbooks anytime from your workspace.',
      ].join('\n'),
    };
  }
  if (lang === 'ja') {
    return {
      subject: `${brand} パス有効化完了：${roomLabel}`,
      text: [
        'こんにちは。',
        '',
        `ルーム「${roomLabel}」(/r/${tenantSlug}) のプラン（${planName}）が有効になりました。`,
        `有効期限：${expText}`,
        '',
        'ワークスペースからいつでも曲目管理・エクスポートが可能です。',
      ].join('\n'),
    };
  }
  return {
    subject: `${brand} 房卡已生效：${roomLabel}`,
    text: [
      '你好：',
      '',
      `你的点歌房间「${roomLabel}」（/r/${tenantSlug}）已成功激活 ${planName}。`,
      `当前有效期至：${expText}`,
      '',
      '可随时登录工作台管理歌单与现场数据。',
    ].join('\n'),
  };
}

export function createMailerService(config, { fetchImpl = globalThis.fetch, log = defaultLog, env = process.env } = {}) {
  const outbox = [];

  function pushOutbox(entry) {
    outbox.push(entry);
    if (outbox.length > MAX_TEST_OUTBOX) {
      outbox.splice(0, outbox.length - MAX_TEST_OUTBOX);
    }
  }

  async function resolveJmapAccessToken(settings, requestJson) {
    if (settings.hasDirectBearer) {
      return { accessToken: settings.jmapToken, sessionUrl: settings.jmapSessionUrl };
    }
    const ep = deriveStalwartEndpoints(settings.jmapSessionUrl);
    const { verifier, challenge } = createPkcePair();
    const state = b64url(randomBytes(12));

    const authResp = await requestJson(
      ep.auth,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          type: 'authCode',
          accountName: settings.jmapUsername,
          accountSecret: settings.jmapPassword,
          clientId: STALWART_CLIENT_ID,
          redirectUri: ep.redirectUri,
          scope: STALWART_SCOPE,
          state,
          codeChallenge: challenge,
          codeChallengeMethod: 'S256',
        }),
      },
      'jmap_auth'
    );
    if (authResp?.type !== 'authenticated' || !authResp.client_code) {
      throw new Error(`jmap_auth_rejected_${authResp?.type || 'unknown'}`);
    }

    const tokenResp = await requestJson(
      ep.token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: authResp.client_code,
          client_id: STALWART_CLIENT_ID,
          redirect_uri: ep.redirectUri,
          code_verifier: verifier,
        }).toString(),
      },
      'jmap_token'
    );
    if (!tokenResp?.access_token) {
      throw new Error('jmap_no_access_token');
    }
    return { accessToken: tokenResp.access_token, sessionUrl: ep.session };
  }

  async function sendMail({ to, subject, text, kind = 'transactional', meta = {}, timeoutMs = DEFAULT_MAIL_TIMEOUT_MS } = {}) {
    const settings = resolveMailSettings(config, env);
    const recipient = normalizeEmail(to);
    if (!recipient) {
      return { sent: false, status: 'failed', reason: 'invalid_recipient' };
    }
    const domain = recipient.split('@')[1] || '';

    if (settings.mode === 'test' || !settings.jmapConfigured) {
      const status = settings.mode === 'test' ? 'test_outbox' : 'not_configured';
      pushOutbox({
        id: randomUUID(),
        kind,
        to: recipient,
        from: settings.from || 'no-reply@example.com',
        subject: String(subject || ''),
        text: String(text || ''),
        meta,
        status,
        createdAt: Date.now(),
      });
      return { sent: settings.mode === 'test', status, recipientDomain: domain };
    }

    const budgetMs = Math.min(Math.max(500, Number(timeoutMs) || DEFAULT_MAIL_TIMEOUT_MS), DEFAULT_MAIL_TIMEOUT_MS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('mail_timeout')), budgetMs);

    const requestJson = async (url, init, label) => {
      const res = await fetchImpl(url, { ...init, signal: controller.signal });
      if (!res.ok) throw new Error(`${label}_http_${res.status}`);
      return res.json();
    };

    try {
      const { accessToken, sessionUrl } = await resolveJmapAccessToken(settings, requestJson);
      const sessionResp = await requestJson(
        sessionUrl,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        },
        'jmap_session'
      );
      const accountId = sessionResp?.primaryAccounts?.['urn:ietf:params:jmap:mail'];
      const apiUrl = sessionResp?.apiUrl || `${new URL(sessionUrl).origin}/jmap/`;
      if (!accountId) throw new Error('jmap_no_account');

      const jmapCall = (methodCalls) =>
        requestJson(
          apiUrl,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ using: JMAP_USING, methodCalls }),
          },
          'jmap_api'
        );

      const metaResp = await jmapCall([
        ['Mailbox/get', { accountId, ids: null, properties: ['id', 'role'] }, 'm'],
        ['Identity/get', { accountId, ids: null }, 'i'],
      ]);
      const mailboxes = jmapResult(metaResp?.methodResponses, 'Mailbox/get', 'm')?.list || [];
      const draftsId = mailboxes.find((mb) => mb.role === 'drafts')?.id;
      const sentId = mailboxes.find((mb) => mb.role === 'sent')?.id;
      if (!draftsId || !sentId) throw new Error('jmap_missing_mailboxes');

      const identities = jmapResult(metaResp?.methodResponses, 'Identity/get', 'i')?.list || [];
      const identity = identities.find((id) => String(id.email || '').toLowerCase() === settings.from) || identities[0];
      if (!identity?.id) throw new Error('jmap_no_identity');

      const senderDomain = (identity.email || settings.from).split('@')[1] || 'example.com';
      const messageIdBare = `${randomUUID()}@${senderDomain}`;
      const submitResp = await jmapCall([
        [
          'Email/set',
          {
            accountId,
            create: {
              draft: {
                mailboxIds: { [draftsId]: true },
                keywords: { $draft: true, $seen: true },
                from: [{ name: settings.fromName, email: identity.email || settings.from }],
                to: [{ email: recipient }],
                subject: String(subject || ''),
                messageId: [messageIdBare],
                bodyValues: { body: { value: String(text || '') } },
                textBody: [{ partId: 'body', type: 'text/plain' }],
              },
            },
          },
          'e',
        ],
        [
          'EmailSubmission/set',
          {
            accountId,
            create: { sub: { identityId: identity.id, emailId: '#draft' } },
            onSuccessUpdateEmail: {
              '#sub': {
                [`mailboxIds/${draftsId}`]: null,
                [`mailboxIds/${sentId}`]: true,
                'keywords/$draft': null,
              },
            },
          },
          's',
        ],
      ]);

      const createdSub = jmapResult(submitResp?.methodResponses, 'EmailSubmission/set', 's')?.created?.sub;
      if (!createdSub?.id) throw new Error('jmap_submission_failed');

      log('mail.sent', { kind, recipient_domain: domain, message_id: `<${messageIdBare}>` });
      return { sent: true, status: 'sent', messageId: `<${messageIdBare}>`, submissionId: createdSub.id };
    } catch (err) {
      const reason = err?.name === 'AbortError' || String(err?.message || '').includes('timeout')
        ? 'timeout'
        : String(err?.message || 'mail_error');
      log('mail.failed', { kind, recipient_domain: domain, reason });
      return { sent: false, status: 'failed', reason };
    } finally {
      clearTimeout(timer);
    }
  }

  async function sendPasswordReset({ to, url, locale = 'zh', ttlMinutes = 60 } = {}) {
    const settings = resolveMailSettings(config, env);
    const tpl = buildPasswordResetTemplate({ appName: settings.fromName, email: to, url, locale, ttlMinutes });
    return sendMail({ to, subject: tpl.subject, text: tpl.text, kind: 'password_reset', meta: { url } });
  }

  async function sendEmailOtp({ to, otp, type = 'sign-in', locale = 'zh', ttlMinutes = 10 } = {}) {
    const settings = resolveMailSettings(config, env);
    const tpl = buildEmailOtpTemplate({ appName: settings.fromName, otp, type, locale, ttlMinutes });
    return sendMail({ to, subject: tpl.subject, text: tpl.text, kind: 'email_otp', meta: { otp, type } });
  }

  async function sendRentalReceipt({ to, stageName, tenantSlug, planName, expiresAt, locale = 'zh' } = {}) {
    const settings = resolveMailSettings(config, env);
    const tpl = buildRentalReceiptTemplate({ appName: settings.fromName, stageName, tenantSlug, planName, expiresAt, locale });
    return sendMail({ to, subject: tpl.subject, text: tpl.text, kind: 'rental_receipt', meta: { tenantSlug, planName, expiresAt } });
  }

  async function notifyOps({ event, tenantId = null, tenantSlug = '', userId = null, meta = {} } = {}) {
    const settings = resolveMailSettings(config, env);
    if (!settings.notifyWebhookUrl) {
      return { sent: false, status: 'not_configured' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('webhook_timeout')), DEFAULT_MAIL_TIMEOUT_MS);
    try {
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
      if (settings.notifyWebhookSecret) {
        headers[settings.notifyWebhookHeader] = settings.notifyWebhookSecret;
      }
      const res = await fetchImpl(settings.notifyWebhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          event: clean(String(event || ''), 64),
          tenantId,
          tenantSlug: clean(String(tenantSlug || ''), 64),
          userId,
          meta,
          occurredAt: new Date().toISOString(),
        }),
        signal: controller.signal,
      });
      return { sent: res.ok, status: res.ok ? 'sent' : 'failed', httpStatus: res.status };
    } catch (err) {
      return { sent: false, status: 'failed', reason: String(err?.message || 'webhook_error') };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    sendMail,
    sendPasswordReset,
    sendEmailOtp,
    sendRentalReceipt,
    notifyOps,
    getTestOutbox: () => [...outbox],
    clearTestOutbox: () => { outbox.length = 0; },
  };
}
