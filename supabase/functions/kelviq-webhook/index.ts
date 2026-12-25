// Supabase Edge Function: kelviq-webhook
//
// Receives subscription lifecycle events from Kelviq and keeps the shared
// `subscriptions` table in sync (gateway = 'kelviq'), the same table the
// Polar webhook writes to (gateway = 'polar') — the rest of the app just
// reads `is_pro` / `pro_until` regardless of which gateway a user is on.
//
// ALSO mirrors every event into RevenueCat via its External Purchases API
// ("Build your own" custom billing provider integration, beta), so a
// Kelviq (web) purchase shows up as an active entitlement to any client
// using RevenueCat's SDK (e.g. a mobile app), without that app needing to
// know Kelviq exists. See supabase/functions/_shared/revenuecat.ts and
// docs/revenuecat-kelviq-integration.md for the full mapping and setup
// steps. This mirroring is best-effort: a RevenueCat failure is logged
// and swallowed, never allowed to fail the Kelviq webhook response — the
// Supabase `subscriptions` table write (this app's actual source of
// truth) must never be rolled back or retried because of a RevenueCat
// hiccup on the other side.
//
// Docs used: https://docs.kelviq.com/guides/webhooks
// NOTE: the signing-verification steps below were read from a page that
// was only partially available when this was written. Before relying on
// this in production, trigger one real test webhook delivery from the
// Kelviq dashboard, check this function's logs to confirm the signature
// verifies successfully, and double-check the field names under
// `data.object` against what Kelviq actually sent (this function logs the
// full payload on any unhandled shape).
//
// Deploy with verify_jwt = false — Kelviq can't send a Supabase user JWT,
// so this function authenticates the request itself via Kelviq's webhook
// signature instead.
//
// Also handles one-time UPI payments (billing_mode = "manual" in metadata) —
// these have no subscription object, so is_pro/pro_until are set directly
// from the plan duration (30/365 days) with no recurring renewal expected.
//
// Required secrets:
//   KELVIQ_WEBHOOK_SECRET      - from the Kelviq dashboard's webhook endpoint page,
//                                looks like "kq_whsec_..."
//   SUPABASE_URL               - usually auto-provided in Edge Functions
//   SUPABASE_SERVICE_ROLE_KEY  - from Project Settings > API (NOT the anon key)
//
// Additional secrets for the RevenueCat mirror (see docs/revenuecat-kelviq-integration.md):
//   REVENUECAT_SECRET_API_KEY
//   REVENUECAT_API_BASE_URL              (optional; defaults to https://api.revenuecat.com)
//   REVENUECAT_PRODUCT_ID_MONTHLY
//   REVENUECAT_PRODUCT_ID_YEARLY
//   REVENUECAT_PRODUCT_ID_ONETIME_MONTHLY (optional, only if UPI one-time mode is used)
//   REVENUECAT_PRODUCT_ID_ONETIME_YEARLY  (optional, only if UPI one-time mode is used)

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  buildOneTimePurchaseCorrection,
  buildOneTimeReceipt,
  buildRefundReceipt,
  buildSubscriptionPaymentOnly,
  buildSubscriptionReceipt,
  fetchKelviqTransaction,
  kelviqPayoutAttributes,
  kelviqTransactionToPayout,
  KelviqApiError,
  oneTimePurchasePaymentIdentifier,
  postExternalReceipt,
  postSubscriberAttributes,
  refundPaymentIdentifier,
  resolveRevenueCatProductId,
  RevenueCatApiError,
  subscriptionPaymentIdentifier,
  type KelviqNetPayout,
  type RevenueCatOneTimePurchase,
  type RevenueCatPayment,
  type RevenueCatPeriod,
} from "../_shared/revenuecat.ts";

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const MAX_CLOCK_SKEW_SECONDS = 300;

const ACTIVE_EVENTS = new Set(["subscription.created", "subscription.updated"]);
const INACTIVE_EVENTS = new Set(["subscription.cancelled"]);
// One-time UPI payments (no subscription object at all) — recognized by
// metadata.billing_mode === "manual", set by kelviq-checkout at creation.
// Accept whichever of these event names Kelviq actually fires for a
// completed one-time order; unmatched ones are ignored harmlessly.
const ONE_TIME_EVENTS = new Set(["order.created", "order.completed", "checkout.completed", "payment.succeeded"]);
// Kelviq event names used for refunds — ADJUST to match what Kelviq's
// dashboard actually fires (not fully confirmed at the time this was
// written; log a 'kelviq-webhook: unhandled refund-shaped event' message
// will show the real name on first delivery if this guess is wrong).
const REFUND_EVENTS = new Set(["payment.refunded", "subscription.refunded", "order.refunded"]);
// Fires once per paid invoice (initial charge AND every renewal) with the
// authoritative `transaction_id` -- the ONLY source of a real payout amount
// used to post a RevenueCat payment. See the file-level note above
// buildOneTimePurchaseCorrection in _shared/revenuecat.ts for why the old
// fee-schedule estimate is no longer used at all: subscription.created and
// the one-time order events below now grant entitlement only and defer
// payment mirroring to this event.
const INVOICE_PAID_EVENTS = new Set(["invoice.paid"]);
const PLAN_DURATION_DAYS: Record<string, number> = { monthly: 30, yearly: 365 };
const KELVIQ_API_BASE_URL = Deno.env.get("KELVIQ_API_BASE_URL") ?? "https://api.kelviq.com";

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// --- RevenueCat mirroring -----------------------------------------------
//
// Every call in here is wrapped so a failure is logged, never thrown —
// see the file-level comment above for why.

async function mirrorToRevenueCat(body: ReturnType<typeof buildSubscriptionReceipt>, context: string) {
  const secretKey = Deno.env.get("REVENUECAT_SECRET_API_KEY");
  if (!secretKey) {
    // Not configured — treat the RevenueCat mirror as opt-in. Once it's
    // set up, every new event starts flowing; nothing needs to change
    // here. See docs/revenuecat-kelviq-integration.md.
    return;
  }
  try {
    await postExternalReceipt(secretKey, body);
  } catch (err) {
    if (err instanceof RevenueCatApiError) {
      console.error(`kelviq-webhook: RevenueCat mirror failed (${context})`, err.status, err.body);
    } else {
      console.error(`kelviq-webhook: RevenueCat mirror threw (${context})`, err);
    }
  }
}

function getEnv(name: string): string | undefined {
  return Deno.env.get(name);
}

/** Records the gross/fee/tax/net breakdown on the subscriber's RevenueCat
 * profile (see postSubscriberAttributes in _shared/revenuecat.ts for why —
 * the External Purchases API has no gross/net split, so the payment's
 * `amount_in_local_currency.gross` field carries NET payout instead, and
 * this is how the original gross customer price stays visible). */
async function mirrorPayoutAttributes(customerId: string, payout: KelviqNetPayout, context: string) {
  const secretKey = Deno.env.get("REVENUECAT_SECRET_API_KEY");
  if (!secretKey) return;
  try {
    await postSubscriberAttributes(secretKey, customerId, kelviqPayoutAttributes(payout));
  } catch (err) {
    if (err instanceof RevenueCatApiError) {
      console.error(`kelviq-webhook: RevenueCat subscriber attributes failed (${context})`, err.status, err.body);
    } else {
      console.error(`kelviq-webhook: RevenueCat subscriber attributes threw (${context})`, err);
    }
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const webhookId = req.headers.get("webhook-id");
  const webhookTimestamp = req.headers.get("webhook-timestamp");
  const webhookSignature = req.headers.get("webhook-signature");
  const rawBody = await req.text();

  if (!webhookId || !webhookTimestamp || !webhookSignature) {
    return new Response(JSON.stringify({ received: false, error: "Missing signature headers" }), { status: 401 });
  }

  const skew = Math.abs(Date.now() / 1000 - Number(webhookTimestamp));
  if (!Number.isFinite(skew) || skew > MAX_CLOCK_SKEW_SECONDS) {
    return new Response(JSON.stringify({ received: false, error: "Timestamp out of range" }), { status: 401 });
  }

  const secret = Deno.env.get("KELVIQ_WEBHOOK_SECRET")!;
  const expected = await hmacHex(secret, `${webhookId}.${webhookTimestamp}.${rawBody}`);

  // webhook-signature can contain multiple space-separated "v1,<sig>" values;
  // accept if any match.
  const providedSigs = webhookSignature
    .split(" ")
    .map((s) => s.split(",")[1])
    .filter(Boolean) as string[];

  if (!providedSigs.some((sig) => timingSafeEqual(sig, expected))) {
    return new Response(JSON.stringify({ received: false, error: "Invalid signature" }), { status: 403 });
  }

  let payload: any;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response(JSON.stringify({ received: false, error: "Invalid JSON" }), { status: 400 });
  }

  const type: string = payload?.type;
  const obj = payload?.data?.object;

  if (!type || !obj) {
    console.error("kelviq-webhook: payload missing type/data.object", rawBody);
    return new Response(JSON.stringify({ received: true }), { status: 200 });
  }

  // metadata.user_id is the most reliable way to find our user (it's what we
  // set it to at checkout creation) — fall back to Kelviq's own customer_id
  // field, which for recurring subscriptions is also our user id. invoice.paid
  // carries customer_id directly on data.object (not nested under `customer`).
  const userId: string | undefined = obj.metadata?.user_id ?? obj.customer?.customer_id ?? obj.customer_id;

  if (!userId) {
    console.error(`kelviq-webhook: no user id on ${type} payload`, JSON.stringify(obj));
    return new Response(JSON.stringify({ received: true }), { status: 200 });
  }

  // --- Refunds -----------------------------------------------------------
  // Reported to RevenueCat only (no purchase object, no Supabase state
  // change beyond what the matching subscription/order event already
  // does) — a negative-gross payment against the same
  // source_subscription_identifier used for the original charge.
  if (REFUND_EVENTS.has(type)) {
    const sourceSubscriptionIdentifier: string | undefined = obj.subscription_id ?? obj.id;
    const refundId: string | undefined = obj.id ?? obj.refund_id;
    const grossRefunded: number | undefined = obj.amount ?? obj.refunded_amount;
    const currency: string | undefined = obj.currency;
    if (!sourceSubscriptionIdentifier || !refundId || grossRefunded == null || !currency) {
      console.error("kelviq-webhook: refund event missing required fields — adjust REFUND_EVENTS field mapping to match Kelviq's real payload", JSON.stringify(obj));
    } else {
      const isOneTime = obj.metadata?.billing_mode === "manual";
      // The payout impact of a refund is the FULL gross amount, not
      // gross-minus-fee: Kelviq's fee page states refunds do NOT return
      // the original transaction fee, so that fee was already paid out
      // and gone before the refund — the whole refunded gross comes back
      // out of payout. (Net payout of the ORIGINAL charge already
      // accounted for the fee once; this refund removes the rest.)
      const payout: KelviqNetPayout = { gross: grossRefunded, fee: 0, tax: 0, net: grossRefunded, currency };
      const refundIdentifier = refundPaymentIdentifier(sourceSubscriptionIdentifier, refundId);
      await mirrorToRevenueCat(
        buildRefundReceipt(
          sourceSubscriptionIdentifier,
          refundIdentifier,
          new Date().toISOString(),
          payout.net,
          currency,
          isOneTime ? "external_purchase_payment" : "external_subscription_payment",
        ),
        `refund ${refundIdentifier}`,
      );
      await mirrorPayoutAttributes(userId, { ...payout, gross: -payout.gross, net: -payout.net }, `refund ${refundIdentifier}`);
      await supabaseAdmin
        .from("subscriptions")
        .update({ revenuecat_last_payment_identifier: refundIdentifier })
        .eq("user_id", userId)
        .eq("gateway", "kelviq");
    }
    return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  }

  // One-time UPI purchase (manual renewal, no subscription object/mandate).
  // Guarded on billing_mode === "manual" so this never double-fires on the
  // checkout.completed event a *recurring* subscription also sends.
  if (ONE_TIME_EVENTS.has(type) && obj.metadata?.billing_mode === "manual") {
    const plan: string = obj.metadata?.plan === "yearly" ? "yearly" : "monthly";
    const durationDays = PLAN_DURATION_DAYS[plan];
    const now = new Date();
    const proUntilDate = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);
    const proUntil = proUntilDate.toISOString();
    const productId = resolveRevenueCatProductId(plan as "monthly" | "yearly", "manual", getEnv);
    const orderId: string | undefined = obj.id;
    if (productId && orderId) {
      // Entitlement only -- no payment. The matching invoice.paid event
      // (same order_id) carries the authoritative netPayout and is what
      // actually mirrors a payment to RevenueCat; see INVOICE_PAID_EVENTS
      // below. A payment-only resend against an existing one-time purchase
      // is silently ignored by RevenueCat (confirmed live), so posting an
      // estimate here now would be both wrong AND unfixable in place later.
      const purchase: RevenueCatOneTimePurchase = {
        customerId: userId,
        sourcePurchaseIdentifier: orderId,
        sourceProductIdentifier: productId,
        status: "owned",
        updatedAt: now.toISOString(),
      };
      await mirrorToRevenueCat(buildOneTimeReceipt(purchase, null), `one-time order ${orderId}`);
    } else if (!productId) {
      console.error(`kelviq-webhook: no REVENUECAT_PRODUCT_ID_ONETIME_* configured for plan=${plan} — skipping RevenueCat mirror`);
    }

    const { error } = await supabaseAdmin.from("subscriptions").upsert({
      user_id: userId,
      is_pro: true,
      gateway: "kelviq",
      billing_mode: "manual",
      plan,
      pro_until: proUntil,
      kelviq_customer_id: obj.customer?.id ?? obj.customer?.customer_id ?? null,
      kelviq_subscription_id: null,
      updated_at: now.toISOString(),
    });
    if (error) console.error("kelviq-webhook: upsert (one-time/manual) failed", error);

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (ACTIVE_EVENTS.has(type)) {
    const status: string | undefined = obj.status;
    const endDate: string | null = obj.end_date ?? null;
    const startDate: string | null = obj.current_period_start ?? obj.start_date ?? null;
    const plan: "monthly" | "yearly" = obj.charge_period === "YEARLY" ? "yearly" : "monthly";
    const now = new Date().toISOString();
    const productId = resolveRevenueCatProductId(plan, "auto", getEnv);
    const subscriptionId: string | undefined = obj.id;
    if (productId && subscriptionId && endDate) {
      // Entitlement/period only -- no payment here. The matching
      // invoice.paid event (same subscription_id) carries the
      // authoritative netPayout for the charge that created/renewed this
      // period; see INVOICE_PAID_EVENTS below.
      const period: RevenueCatPeriod = {
        customerId: userId,
        sourceSubscriptionIdentifier: subscriptionId,
        sourceProductIdentifier: productId,
        currentPeriodStartsAt: startDate ?? now,
        currentPeriodEndsAt: endDate,
        givesAccess: status !== "canceled",
        status: status === "canceled" ? "expired" : "active",
        autoRenewalStatus: status === "canceled" ? "will_not_renew" : "will_renew",
        updatedAt: now,
      };
      await mirrorToRevenueCat(buildSubscriptionReceipt(period, null), `${type} ${subscriptionId}`);
    } else if (!productId) {
      console.error(`kelviq-webhook: no REVENUECAT_PRODUCT_ID_* configured for plan=${plan} — skipping RevenueCat mirror`);
    }

    // `subscription.updated` can represent "cancels at period end" (status
    // still active, end_date set) — stay Pro until that date, same as the
    // Polar webhook's handling of a scheduled cancellation.
    const { error } = await supabaseAdmin.from("subscriptions").upsert({
      user_id: userId,
      is_pro: status !== "canceled",
      gateway: "kelviq",
      billing_mode: "auto",
      plan,
      pro_until: endDate,
      kelviq_customer_id: obj.customer?.id ?? null,
      kelviq_subscription_id: obj.id ?? null,
      updated_at: now,
    });
    if (error) console.error("kelviq-webhook: upsert (active/updated) failed", error);
  } else if (INACTIVE_EVENTS.has(type)) {
    const now = new Date().toISOString();
    const { error } = await supabaseAdmin.from("subscriptions").upsert({
      user_id: userId,
      is_pro: false,
      gateway: "kelviq",
      pro_until: null,
      kelviq_subscription_id: obj.id ?? null,
      updated_at: now,
    });
    if (error) console.error("kelviq-webhook: upsert (cancelled) failed", error);

    const subscriptionId: string | undefined = obj.id;
    const plan: "monthly" | "yearly" = obj.charge_period === "YEARLY" ? "yearly" : "monthly";
    const productId = resolveRevenueCatProductId(plan, "auto", getEnv);
    if (productId && subscriptionId) {
      const startDate: string | null = obj.current_period_start ?? obj.start_date ?? null;
      const period: RevenueCatPeriod = {
        customerId: userId,
        sourceSubscriptionIdentifier: subscriptionId,
        sourceProductIdentifier: productId,
        currentPeriodStartsAt: startDate ?? now,
        currentPeriodEndsAt: now,
        givesAccess: false,
        status: "expired",
        autoRenewalStatus: "will_not_renew",
        updatedAt: now,
      };
      await mirrorToRevenueCat(buildSubscriptionReceipt(period, null), `cancellation ${subscriptionId}`);
    }
  } else if (INVOICE_PAID_EVENTS.has(type)) {
    // The ONLY place a RevenueCat payment is ever posted now. See the
    // comment above INVOICE_PAID_EVENTS and the note above
    // computeKelviqNetPayout in _shared/revenuecat.ts for why: the old
    // fee-schedule estimate is gone from the live path entirely, not just
    // de-prioritized. If Kelviq's transaction isn't fetchable or isn't
    // `status: "success"` yet, this logs and returns WITHOUT posting
    // anything -- entitlement was already granted by subscription.created
    // / the one-time order event, so the user keeps access either way;
    // only the payment mirror (and the subscriber-attribute breakdown) is
    // deferred, pending a real invoice.paid redelivery or a manual Kelviq
    // dashboard resend.
    const transactionId: string | undefined = obj.transaction_id;
    const subscriptionId: string | undefined = obj.subscription_id ?? null;
    const orderId: string | undefined = obj.order_id ?? null;
    const paidAt: string | undefined = obj.paid_at;

    if (!transactionId) {
      // Unpaid or zero-total invoice -- transaction_id is null for these
      // per Kelviq's docs. Nothing to reconcile.
      return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    const kelviqApiKey = Deno.env.get("KELVIQ_API_KEY");
    if (!kelviqApiKey) {
      console.error(`kelviq-webhook: invoice.paid ${transactionId} received but KELVIQ_API_KEY is not configured — cannot fetch authoritative payout, skipping`);
      return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    let payout: KelviqNetPayout;
    try {
      const tx = await fetchKelviqTransaction(kelviqApiKey, transactionId, KELVIQ_API_BASE_URL);
      if (tx.status !== "success") {
        console.error(`kelviq-webhook: invoice.paid transaction ${transactionId} has status=${tx.status}, not "success" — deferring, no payout mirrored yet`);
        await supabaseAdmin.from("subscriptions").update({ kelviq_transaction_id: transactionId }).eq("user_id", userId).eq("gateway", "kelviq");
        return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      payout = kelviqTransactionToPayout(tx);
    } catch (err) {
      if (err instanceof KelviqApiError) {
        console.error(`kelviq-webhook: fetchKelviqTransaction(${transactionId}) failed`, err.status, err.body);
      } else {
        console.error(`kelviq-webhook: fetchKelviqTransaction(${transactionId}) threw`, err);
      }
      // No authoritative payout available -- do NOT fall back to an
      // estimate. Persist the transaction_id so this is easy to find and
      // manually reconcile/retry later.
      await supabaseAdmin.from("subscriptions").update({ kelviq_transaction_id: transactionId }).eq("user_id", userId).eq("gateway", "kelviq");
      return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    await mirrorPayoutAttributes(userId, payout, `invoice.paid ${transactionId}`);

    let paymentIdentifier: string;
    if (subscriptionId) {
      // Renewals/initial charge alike: each paid invoice has its own
      // transaction_id, so each gets its own identifier under the
      // subscription's namespace -- renewals never collide with the
      // initial charge or with each other.
      paymentIdentifier = subscriptionPaymentIdentifier(subscriptionId, transactionId);
      const payment: RevenueCatPayment = {
        sourceSubscriptionIdentifier: subscriptionId,
        paymentIdentifier,
        processedAt: paidAt ?? new Date().toISOString(),
        gross: payout.net,
        currency: payout.currency,
      };
      await mirrorToRevenueCat(buildSubscriptionPaymentOnly(payment), `invoice.paid ${transactionId} (subscription ${subscriptionId})`);
    } else if (orderId) {
      // One-time purchase: RevenueCat silently ignores a payment-only
      // resend against an existing external_purchase, so this MUST
      // resend the full purchase object too (buildOneTimePurchaseCorrection
      // enforces that at the type level). Look up the plan from the
      // Supabase row the order event already wrote, to resolve the
      // product id.
      const { data: row } = await supabaseAdmin
        .from("subscriptions")
        .select("plan")
        .eq("user_id", userId)
        .eq("gateway", "kelviq")
        .eq("billing_mode", "manual")
        .maybeSingle();
      const plan = (row?.plan === "yearly" ? "yearly" : "monthly") as "monthly" | "yearly";
      const productId = resolveRevenueCatProductId(plan, "manual", getEnv);
      if (!productId) {
        console.error(`kelviq-webhook: invoice.paid ${transactionId} for order ${orderId} but no REVENUECAT_PRODUCT_ID_ONETIME_* configured for plan=${plan} — skipping`);
        await supabaseAdmin.from("subscriptions").update({ kelviq_transaction_id: transactionId }).eq("user_id", userId).eq("gateway", "kelviq");
        return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      paymentIdentifier = oneTimePurchasePaymentIdentifier(orderId);
      const purchase: RevenueCatOneTimePurchase = {
        customerId: userId,
        sourcePurchaseIdentifier: orderId,
        sourceProductIdentifier: productId,
        status: "owned",
        updatedAt: paidAt ?? new Date().toISOString(),
      };
      const payment: RevenueCatPayment = {
        sourceSubscriptionIdentifier: orderId,
        paymentIdentifier,
        processedAt: paidAt ?? new Date().toISOString(),
        gross: payout.net,
        currency: payout.currency,
      };
      await mirrorToRevenueCat(buildOneTimePurchaseCorrection(purchase, payment), `invoice.paid ${transactionId} (order ${orderId})`);
    } else {
      console.error(`kelviq-webhook: invoice.paid ${transactionId} has neither subscription_id nor order_id — cannot determine which purchase to attach the payment to`, JSON.stringify(obj));
      await supabaseAdmin.from("subscriptions").update({ kelviq_transaction_id: transactionId }).eq("user_id", userId).eq("gateway", "kelviq");
      return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    await supabaseAdmin
      .from("subscriptions")
      .update({ kelviq_transaction_id: transactionId, revenuecat_last_payment_identifier: paymentIdentifier })
      .eq("user_id", userId)
      .eq("gateway", "kelviq");
  }
  // Other event types (checkout.completed, customer.*, etc.) are
  // ignored for now — subscription.* events are enough to drive is_pro.

  return new Response(JSON.stringify({ received: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});
