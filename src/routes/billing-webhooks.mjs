// Billing Webhook Routes:
// POST /api/webhooks/stripe — sole paid fulfillment authority for online checkouts.
// Reads exact raw bytes for HMAC-SHA256 signature verification and emits server-authoritative `purchase` analytics.
import { json, readRawBody } from '../http/utils.mjs';

const MAX_WEBHOOK_BYTES = 256 * 1024;

export function createBillingWebhookRoutes(ctx) {
  const { services } = ctx;

  return async function handleBillingWebhookRoutes(req, res, url) {
    if (url.pathname !== '/api/webhooks/stripe') return false;
    const method = String(req.method || 'GET').toUpperCase();
    if (method !== 'POST') {
      json(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    let rawBuf;
    try {
      rawBuf = await readRawBody(req, MAX_WEBHOOK_BYTES);
    } catch (err) {
      json(res, err?.code === 'TOO_LARGE' ? 413 : 400, { error: 'invalid_body' });
      return true;
    }

    const sigHeader = req.headers['stripe-signature'] || '';
    const result = await services.billing.verifyAndProcessStripeWebhook(rawBuf, sigHeader);

    if (!result.ok) {
      json(res, result.status || 400, {
        error: result.code || 'webhook_error',
        reason: result.reason || '',
      });
      return true;
    }

    if (result.handled && !result.alreadyFulfilled && result.order) {
      ctx.sse?.broadcastTenant?.(result.order.tenantId);

      void ctx.services.analyticsServer?.emitServerEvent?.({
        tenantId: result.order.tenantId,
        eventName: 'purchase',
        req,
        userId: result.order.userId,
        transactionId: result.order.id,
        currency: result.order.currency || 'USD',
        value: (Number(result.order.amountCents) || 0) / 100,
        props: {
          provider: 'stripe',
          plan_id: result.order.planId,
          payment_channel: result.order.paymentChannel || 'stripe_card',
        },
      });
    }

    json(res, 200, {
      received: true,
      handled: Boolean(result.handled),
      alreadyFulfilled: Boolean(result.alreadyFulfilled),
    });
    return true;
  };
}
