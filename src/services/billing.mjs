// Billing Service:
// - Rail A: Atomic Redeem / Activation Code redemption (works 100% in Mainland China & Global at 0% fee).
// - Rail B: Stripe Checkout Prepaid Time Passes (`mode: 'payment'`, `ui_mode: 'embedded'` default)
//   unlocking Card + Apple Pay + Alipay + WeChat Pay, with HMAC-verified idempotent webhook authority.
import crypto from 'node:crypto';
import { clean, timingSafeMatch } from '../core/sanitize.mjs';

const STRIPE_API_BASE = 'https://api.stripe.com/v1';
const DEFAULT_STRIPE_API_VERSION = '2026-04-22.dahlia';
const STRIPE_TIMEOUT_MS = 10000;
const WEBHOOK_TOLERANCE_SEC = 300;

export function verifyStripeSignature(rawBodyBuf, sigHeader, secret, {
  toleranceSec = WEBHOOK_TOLERANCE_SEC,
  nowSec = Math.floor(Date.now() / 1000),
} = {}) {
  if (!secret || !sigHeader || typeof sigHeader !== 'string') {
    return { ok: false, reason: 'missing_signature_or_secret' };
  }
  const rawStr = Buffer.isBuffer(rawBodyBuf) ? rawBodyBuf.toString('utf8') : String(rawBodyBuf || '');
  let timestamp = null;
  const v1Sigs = [];
  for (const part of sigHeader.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 't' && /^\d+$/.test(v)) timestamp = Number.parseInt(v, 10);
    else if (k === 'v1' && v) v1Sigs.push(v);
  }
  if (!timestamp || v1Sigs.length === 0) {
    return { ok: false, reason: 'malformed_signature' };
  }
  if (Math.abs(nowSec - timestamp) > toleranceSec) {
    return { ok: false, reason: 'timestamp_out_of_tolerance' };
  }
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawStr}`)
    .digest('hex');

  const matched = v1Sigs.some((sig) => timingSafeMatch(sig, expected));
  return matched ? { ok: true, timestamp } : { ok: false, reason: 'signature_mismatch' };
}

function detectPaymentChannel(session) {
  const explicit = clean(String(session?.payment_method_type || ''), 32).toLowerCase();
  if (explicit === 'alipay') return 'stripe_alipay';
  if (explicit === 'wechat_pay') return 'stripe_wechat_pay';
  if (explicit === 'link') return 'stripe_link';
  const types = Array.isArray(session?.payment_method_types) ? session.payment_method_types : [];
  if (session?.payment_method_options?.wechat_pay && types.length === 1 && types[0] === 'wechat_pay') {
    return 'stripe_wechat_pay';
  }
  if (types.length === 1 && types[0] === 'alipay') return 'stripe_alipay';
  if (types.length === 1 && types[0] === 'wechat_pay') return 'stripe_wechat_pay';
  if (types.length === 1 && types[0] === 'link') return 'stripe_link';
  return 'stripe_card';
}

export function createBillingService({
  config,
  billingRepo,
  tenantsRepo,
  quotaService,
  mailer = null,
  telemetry = null,
  fetchImpl = globalThis.fetch,
}) {
  async function redeemCode({ tenant, user, code }) {
    if (!tenant) return { ok: false, status: 404, code: 'tenant_not_found' };
    if (!user?.id) return { ok: false, status: 401, code: 'unauthenticated' };

    const result = billingRepo.redeemCodeForTenant({
      code,
      tenantId: tenant.id,
      userId: user.id,
    });

    if (!result.ok) {
      return result;
    }

    const plan = billingRepo.getPlan(result.redemption.planId);
    const entitlement = quotaService ? quotaService.getTenantEntitlement(result.tenant) : null;

    if (mailer?.notifyOps) {
      void mailer.notifyOps({
        event: 'billing.redeem_applied',
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        userId: user.id,
        meta: {
          planId: result.redemption.planId,
          durationDays: result.redemption.durationDays,
          codePrefix: result.redemption.codePrefix,
        },
      });
    }
    if (user.email && mailer?.sendRentalReceipt) {
      void mailer.sendRentalReceipt({
        to: user.email,
        stageName: result.tenant.stageName || result.tenant.slug,
        tenantSlug: result.tenant.slug,
        planName: plan?.nameZh || result.redemption.planId,
        expiresAt: result.tenant.expiresAt,
        locale: result.tenant.locale || 'zh',
      });
    }
    telemetry?.logEvent?.('billing.redeem', {
      tenant_id: tenant.id,
      plan_id: result.redemption.planId,
      duration_days: result.redemption.durationDays,
    });

    return {
      ...result,
      entitlement,
    };
  }

  async function createStripeCheckout({ tenant, user, planId, origin, uiMode, currency: requestedCurrency }) {
    if (!config.stripe?.enabled || !config.stripe.secretKey) {
      return { ok: false, status: 503, code: 'stripe_not_configured', message: '在线支付暂未启用，可使用激活码开通' };
    }
    if (!tenant) {
      return { ok: false, status: 404, code: 'tenant_not_found', message: '房间不存在' };
    }
    if (tenant.rentalStatus === 'suspended') {
      return { ok: false, status: 403, code: 'tenant_suspended', message: '该房间已停用，联系管理员处理' };
    }

    const plan = billingRepo.getPlan(planId);
    if (!plan || !plan.active || plan.durationDays <= 0) {
      return { ok: false, status: 400, code: 'invalid_plan', message: '请选择有效的付费时长方案' };
    }

    const rawCurrency = clean(String(requestedCurrency || config.stripe.currency || 'usd'), 8).toLowerCase();
    const currency = rawCurrency === 'cny' ? 'cny' : 'usd';
    const amountCents = currency === 'cny' ? plan.priceCnyCents : plan.priceUsdCents;
    if (!amountCents || amountCents <= 0) {
      return { ok: false, status: 400, code: 'invalid_plan_price', message: '该方案未配置价格' };
    }

    const baseOrigin = clean(String(origin || config.publicUrl || 'http://127.0.0.1:3000'), 256).replace(/\/+$/, '');
    const resolvedUi = uiMode === 'hosted'
      ? 'hosted'
      : (uiMode === 'embedded' ? 'embedded' : (config.stripe.checkoutUiMode || 'embedded'));
    const modeUi = resolvedUi === 'hosted' ? 'hosted' : 'embedded';
    if (modeUi === 'embedded' && !config.stripe.publishableKey) {
      return { ok: false, status: 503, code: 'stripe_publishable_key_missing', message: '在线支付配置不完整，稍后重试' };
    }

    const params = new URLSearchParams();
    params.set('mode', 'payment');
    params.set('client_reference_id', tenant.id);
    if (user?.email) params.set('customer_email', user.email);

    const explicitMethods = Array.isArray(config.stripe.paymentMethods)
      ? config.stripe.paymentMethods.filter(Boolean)
      : [];
    const useDynamicMethods = config.stripe.paymentMethodsMode === 'auto' || explicitMethods.length === 0;
    if (!useDynamicMethods) {
      explicitMethods.forEach((m, idx) => {
        params.set(`payment_method_types[${idx}]`, m);
      });
      if (explicitMethods.includes('wechat_pay')) {
        params.set('payment_method_options[wechat_pay][client]', 'web');
      }
    }

    params.set('line_items[0][quantity]', '1');
    params.set('line_items[0][price_data][currency]', currency);
    params.set('line_items[0][price_data][unit_amount]', String(amountCents));
    params.set('line_items[0][price_data][product_data][name]', `${plan.nameEn} (${tenant.slug})`);
    params.set('line_items[0][price_data][product_data][description]', `${plan.durationDays}-day room pass`);

    params.set('metadata[tenant_id]', tenant.id);
    params.set('metadata[tenant_slug]', tenant.slug);
    params.set('metadata[user_id]', user?.id || '');
    params.set('metadata[plan_id]', plan.id);

    if (modeUi === 'embedded') {
      // Stripe API 2026-04-22.dahlia renamed ui_mode=embedded -> embedded_page.
      params.set('ui_mode', 'embedded_page');
      params.set('redirect_on_completion', 'if_required');
      params.set('return_url', `${baseOrigin}/app?tab=billing&checkout=success&room=${encodeURIComponent(tenant.id)}&session_id={CHECKOUT_SESSION_ID}`);
    } else {
      params.set('success_url', `${baseOrigin}/app?tab=billing&checkout=success&room=${encodeURIComponent(tenant.id)}&session_id={CHECKOUT_SESSION_ID}`);
      params.set('cancel_url', `${baseOrigin}/app?tab=billing&room=${encodeURIComponent(tenant.id)}`);
    }

    const stripeApiVersion = config.stripe.apiVersion || DEFAULT_STRIPE_API_VERSION;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('stripe_timeout')), STRIPE_TIMEOUT_MS);
    try {
      const resp = await fetchImpl(`${STRIPE_API_BASE}/checkout/sessions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.stripe.secretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'Stripe-Version': stripeApiVersion,
        },
        body: params.toString(),
        signal: controller.signal,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.id) {
        const msg = clean(String(data?.error?.message || `HTTP ${resp.status}`), 160);
        telemetry?.logEvent?.('billing.stripe_checkout_failed', {
          tenant_id: tenant.id,
          plan_id: plan.id,
          http_status: resp.status,
        }, 'ERROR');
        return { ok: false, status: 502, code: 'stripe_checkout_failed', message: msg };
      }

      const order = billingRepo.createPendingOrder({
        tenantId: tenant.id,
        userId: user?.id || 'system',
        provider: 'stripe',
        paymentChannel: 'stripe_checkout',
        externalId: data.id,
        planId: plan.id,
        amountCents,
        currency: currency.toUpperCase(),
        metadata: { uiMode: modeUi, slug: tenant.slug },
      });

      telemetry?.logEvent?.('billing.stripe_checkout_created', {
        tenant_id: tenant.id,
        plan_id: plan.id,
        ui_mode: modeUi,
      });

      return {
        ok: true,
        status: 200,
        sessionId: data.id,
        clientSecret: data.client_secret || null,
        checkoutUrl: modeUi === 'hosted' ? (data.url || null) : null,
        publishableKey: config.stripe.publishableKey || '',
        uiMode: modeUi,
        mode: modeUi,
        amountCents,
        currency: currency.toUpperCase(),
        orderId: order.id,
      };
    } catch (err) {
      telemetry?.captureException?.(err, { action: 'createStripeCheckout', tenant_id: tenant.id });
      return { ok: false, status: 502, code: 'stripe_network_error', message: '支付服务暂时不可用，稍后重试' };
    } finally {
      clearTimeout(timer);
    }
  }

  // Read-only post-return status check for /app?tab=billing&session_id=cs_...
  // NEVER mutates orders or grants entitlements; webhook remains the sole fulfillment authority.
  async function getStripeCheckoutStatus({ sessionId, order }) {
    if (!order) {
      return { ok: false, status: 404, code: 'order_not_found' };
    }
    if (order.status === 'paid') {
      return {
        ok: true,
        status: 200,
        sessionId,
        fulfilled: true,
        orderStatus: order.status,
        stripeStatus: 'complete',
        paymentStatus: 'paid',
      };
    }

    let stripeStatus = null;
    let paymentStatus = 'unpaid';
    if (config.stripe?.enabled && config.stripe.secretKey && sessionId) {
      const stripeApiVersion = config.stripe.apiVersion || DEFAULT_STRIPE_API_VERSION;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('stripe_timeout')), STRIPE_TIMEOUT_MS);
      try {
        const resp = await fetchImpl(`${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(sessionId)}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${config.stripe.secretKey}`,
            Accept: 'application/json',
            'Stripe-Version': stripeApiVersion,
          },
          signal: controller.signal,
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => ({}));
          if (typeof data?.status === 'string') stripeStatus = data.status;
          if (typeof data?.payment_status === 'string') paymentStatus = data.payment_status;
        }
      } catch {
        // Non-fatal: fall back cleanly to local DB order status
      } finally {
        clearTimeout(timer);
      }
    }

    return {
      ok: true,
      status: 200,
      sessionId,
      fulfilled: false,
      orderStatus: order.status,
      stripeStatus,
      paymentStatus,
    };
  }

  async function verifyAndProcessStripeWebhook(rawBodyBuf, sigHeader, { nowSec } = {}) {
    if (!config.stripe?.webhookSecret) {
      return { ok: false, status: 503, code: 'stripe_webhook_not_configured' };
    }
    const sigCheck = verifyStripeSignature(rawBodyBuf, sigHeader, config.stripe.webhookSecret, { nowSec });
    if (!sigCheck.ok) {
      return { ok: false, status: 400, code: 'invalid_stripe_signature', reason: sigCheck.reason };
    }

    let event;
    try {
      const rawStr = Buffer.isBuffer(rawBodyBuf) ? rawBodyBuf.toString('utf8') : String(rawBodyBuf || '');
      event = JSON.parse(rawStr);
    } catch {
      return { ok: false, status: 400, code: 'invalid_json' };
    }

    const eventType = String(event?.type || '');
    const session = event?.data?.object;
    if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(eventType)) {
      return { ok: true, status: 200, handled: false, eventType };
    }

    if (!session || !session.id) {
      return { ok: false, status: 400, code: 'missing_session' };
    }
    if (session.payment_status !== 'paid') {
      return { ok: true, status: 200, handled: false, eventType, reason: 'payment_not_paid' };
    }

    const meta = session.metadata || {};
    const externalId = clean(String(session.id), 128);
    const existing = billingRepo.getOrderByExternalId(externalId);
    const tenantId = existing?.tenantId || clean(String(meta.tenant_id || session.client_reference_id || ''), 64);
    const userId = existing?.userId || clean(String(meta.user_id || 'system'), 64);
    const planId = existing?.planId || clean(String(meta.plan_id || ''), 32);

    if (!tenantId || !planId) {
      return { ok: false, status: 400, code: 'missing_order_metadata' };
    }

    const channel = detectPaymentChannel(session);
    const result = billingRepo.fulfillExternalOrder({
      externalId,
      tenantId,
      userId,
      planId,
      amountCents: Number(session.amount_total ?? existing?.amountCents ?? 0),
      currency: String(session.currency || existing?.currency || 'USD').toUpperCase(),
      paymentChannel: channel,
      provider: 'stripe',
      metadata: {
        stripeEventId: event.id || '',
        stripeEventType: eventType,
        paymentIntent: session.payment_intent || '',
      },
    });

    if (!result.alreadyFulfilled) {
      const plan = billingRepo.getPlan(result.order.planId);
      if (mailer?.notifyOps) {
        void mailer.notifyOps({
          event: 'billing.stripe_paid',
          tenantId: result.tenant.id,
          tenantSlug: result.tenant.slug,
          userId: result.order.userId,
          meta: {
            planId: result.order.planId,
            amountCents: result.order.amountCents,
            currency: result.order.currency,
            channel,
          },
        });
      }
      const customerEmail = session.customer_details?.email || session.customer_email || '';
      if (customerEmail && mailer?.sendRentalReceipt) {
        void mailer.sendRentalReceipt({
          to: customerEmail,
          stageName: result.tenant.stageName || result.tenant.slug,
          tenantSlug: result.tenant.slug,
          planName: plan?.nameEn || result.order.planId,
          expiresAt: result.tenant.expiresAt,
          locale: result.tenant.locale || 'zh',
        });
      }
      telemetry?.logEvent?.('billing.stripe_webhook_paid', {
        tenant_id: result.tenant.id,
        plan_id: result.order.planId,
        channel,
      });
    }

    return {
      ok: true,
      status: 200,
      handled: true,
      alreadyFulfilled: result.alreadyFulfilled,
      eventType,
      order: result.order,
      tenant: result.tenant,
    };
  }

  return {
    redeemCode,
    createStripeCheckout,
    getStripeCheckoutStatus,
    verifyStripeSignature,
    verifyAndProcessStripeWebhook,
  };
}
