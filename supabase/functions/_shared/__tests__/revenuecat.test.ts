// Tests for the RevenueCat External Purchases API payload builders.
// Run with:
//   node --experimental-strip-types --test supabase/functions/_shared/__tests__/revenuecat.test.ts
//
// These only test the PURE mapping functions (no network calls) — they
// verify the JSON shape sent to RevenueCat matches its documented schema,
// not that RevenueCat actually accepts it (there's no sandbox credential
// to test against in this environment). Before trusting this in
// production, do at least one real end-to-end test against RevenueCat's
// beta (a test API key, if they offer one, or a throwaway product) and
// confirm the resulting customer/entitlement in the RevenueCat dashboard
// matches expectations.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildOneTimePurchaseCorrection,
  buildOneTimeReceipt,
  buildRefundReceipt,
  buildSubscriptionPaymentOnly,
  buildSubscriptionReceipt,
  computeKelviqNetPayout,
  fetchKelviqTransaction,
  kelviqPayoutAttributes,
  kelviqTransactionToPayout,
  KelviqApiError,
  oneTimePurchasePaymentIdentifier,
  refundPaymentIdentifier,
  resolveKelviqNetPayout,
  resolveRevenueCatProductId,
  subscriptionPaymentIdentifier,
  type RevenueCatOneTimePurchase,
  type RevenueCatPayment,
  type RevenueCatPeriod,
} from "../revenuecat.ts";

const samplePeriod: RevenueCatPeriod = {
  customerId: "user-123",
  sourceSubscriptionIdentifier: "kelviq-sub-abc",
  sourceProductIdentifier: "minimal_pro_monthly",
  currentPeriodStartsAt: "2026-01-01T00:00:00.000Z",
  currentPeriodEndsAt: "2026-02-01T00:00:00.000Z",
  givesAccess: true,
  status: "active",
  autoRenewalStatus: "will_renew",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const samplePayment: RevenueCatPayment = {
  sourceSubscriptionIdentifier: "kelviq-sub-abc",
  paymentIdentifier: "kelviq-charge-xyz",
  processedAt: "2026-01-01T00:00:00.000Z",
  gross: 9.99,
  currency: "USD",
};

test("buildSubscriptionReceipt: shapes purchase + payment as external_subscription objects", () => {
  const body = buildSubscriptionReceipt(samplePeriod, samplePayment);

  assert.equal(body.purchase?.object, "external_subscription");
  assert.equal(body.purchase?.customer_id, "user-123");
  assert.equal(body.purchase?.source_subscription_identifier, "kelviq-sub-abc");
  assert.equal(body.purchase?.source_product_identifier, "minimal_pro_monthly");
  assert.equal(body.purchase?.current_period_starts_at, "2026-01-01T00:00:00.000Z");
  assert.equal(body.purchase?.current_period_ends_at, "2026-02-01T00:00:00.000Z");
  assert.equal(body.purchase?.gives_access, true);
  assert.equal(body.purchase?.status, "active");
  assert.equal(body.purchase?.auto_renewal_status, "will_renew");
  assert.equal(body.purchase?.environment, "production");

  assert.equal(body.payment?.object, "external_subscription_payment");
  assert.equal(body.payment?.source_subscription_identifier, "kelviq-sub-abc");
  assert.equal(body.payment?.payment_identifier, "kelviq-charge-xyz");
  assert.deepEqual((body.payment as any).amount_in_local_currency, { gross: 9.99, currency: "USD" });
});

test("buildSubscriptionReceipt: a trial period has no payment (null)", () => {
  const trialPeriod: RevenueCatPeriod = { ...samplePeriod, status: "trialing" };
  const body = buildSubscriptionReceipt(trialPeriod, null);
  assert.equal(body.purchase?.status, "trialing");
  assert.equal(body.payment, null);
});

test("buildOneTimeReceipt: shapes purchase + payment as external_purchase objects", () => {
  const oneTimePurchase: RevenueCatOneTimePurchase = {
    customerId: "user-123",
    sourcePurchaseIdentifier: "kelviq-order-1",
    sourceProductIdentifier: "minimal_pro_onetime_monthly",
    status: "owned",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const body = buildOneTimeReceipt(oneTimePurchase, samplePayment);
  assert.equal(body.purchase?.object, "external_purchase");
  assert.equal(body.purchase?.source_purchase_identifier, "kelviq-order-1");
  assert.equal(body.purchase?.status, "owned");
  // Confirmed against a live RevenueCat 400 response: these subscription-only
  // fields are rejected ("extra fields not permitted") on external_purchase.
  assert.equal((body.purchase as any).source_subscription_identifier, undefined);
  assert.equal((body.purchase as any).current_period_starts_at, undefined);
  assert.equal((body.purchase as any).gives_access, undefined);
  assert.equal((body.purchase as any).auto_renewal_status, undefined);
  assert.equal(body.payment?.object, "external_purchase_payment");
});

test("buildRefundReceipt: null purchase, negative gross, refund's own payment_identifier", () => {
  const body = buildRefundReceipt("kelviq-sub-abc", "kelviq-refund-1", "2026-01-15T00:00:00.000Z", 9.99, "USD");
  assert.equal(body.purchase, null);
  assert.equal(body.payment?.payment_identifier, "kelviq-refund-1");
  assert.equal((body.payment as any).amount_in_local_currency.gross, -9.99);
});

test("buildRefundReceipt: always negates gross even if given a negative number", () => {
  const body = buildRefundReceipt("sub", "refund-2", "2026-01-15T00:00:00.000Z", -9.99, "USD");
  assert.equal((body.payment as any).amount_in_local_currency.gross, -9.99);
});

test("buildRefundReceipt: supports the one-time payment kind", () => {
  const body = buildRefundReceipt("order-1", "refund-3", "2026-01-15T00:00:00.000Z", 99, "INR", "external_purchase_payment");
  assert.equal(body.payment?.object, "external_purchase_payment");
});

test("computeKelviqNetPayout: recurring monthly ($1.16 USD) matches worked example", () => {
  const payout = computeKelviqNetPayout(1.16, "USD", { recurring: true });
  // 3.5% base + 0.7% recurring = 4.2%; fee = 1.16*0.042 + 0.40 = 0.44872 -> 0.45
  assert.equal(payout.fee, 0.45);
  assert.equal(payout.net, 0.71);
  assert.equal(payout.tax, 0);
});

test("computeKelviqNetPayout: recurring yearly ($11.68 USD) matches worked example", () => {
  const payout = computeKelviqNetPayout(11.68, "USD", { recurring: true });
  // fee = 11.68*0.042 + 0.40 = 0.89056 -> 0.89
  assert.equal(payout.fee, 0.89);
  assert.equal(payout.net, 10.79);
});

test("computeKelviqNetPayout: one-time (non-recurring) has no recurring surcharge", () => {
  const payout = computeKelviqNetPayout(1.16, "USD", { recurring: false });
  // fee = 1.16*0.035 + 0.40 = 0.4406 -> 0.44
  assert.equal(payout.fee, 0.44);
  assert.equal(payout.net, 0.72);
});

test("computeKelviqNetPayout: fixed fee only applied for USD", () => {
  const payout = computeKelviqNetPayout(100, "INR", { recurring: false });
  assert.equal(payout.fee, 3.5); // 100 * 0.035, no $0.40 fixed component
  assert.equal(payout.net, 96.5);
});

test("resolveKelviqNetPayout: prefers a real net_payout field on the webhook object over the estimate", () => {
  const payout = resolveKelviqNetPayout(10, "USD", { recurring: true, webhookObject: { net_payout: 8.5 } });
  assert.equal(payout.net, 8.5);
  assert.equal(payout.fee, 1.5);
});

test("resolveKelviqNetPayout: falls back to the fee-schedule estimate when no real field is present", () => {
  const payout = resolveKelviqNetPayout(1.16, "USD", { recurring: true, webhookObject: { amount: 1.16 } });
  assert.equal(payout.net, 0.71);
});

test("kelviqPayoutAttributes: formats a payout breakdown as subscriber attribute strings", () => {
  const attrs = kelviqPayoutAttributes({ gross: 1.16, fee: 0.45, tax: 0, net: 0.71, currency: "USD" });
  assert.deepEqual(attrs, {
    kelviq_gross_amount: "1.16",
    kelviq_fees: "0.45",
    kelviq_tax: "0.00",
    kelviq_net_payout: "0.71",
    kelviq_currency: "USD",
  });
});

test("resolveRevenueCatProductId: recurring monthly/yearly", () => {
  const env: Record<string, string> = {
    REVENUECAT_PRODUCT_ID_MONTHLY: "prod_monthly",
    REVENUECAT_PRODUCT_ID_YEARLY: "prod_yearly",
  };
  assert.equal(resolveRevenueCatProductId("monthly", "auto", (k) => env[k]), "prod_monthly");
  assert.equal(resolveRevenueCatProductId("yearly", "auto", (k) => env[k]), "prod_yearly");
});

test("resolveRevenueCatProductId: one-time (manual/UPI) monthly/yearly", () => {
  const env: Record<string, string> = {
    REVENUECAT_PRODUCT_ID_ONETIME_MONTHLY: "prod_onetime_monthly",
    REVENUECAT_PRODUCT_ID_ONETIME_YEARLY: "prod_onetime_yearly",
  };
  assert.equal(resolveRevenueCatProductId("monthly", "manual", (k) => env[k]), "prod_onetime_monthly");
  assert.equal(resolveRevenueCatProductId("yearly", "manual", (k) => env[k]), "prod_onetime_yearly");
});

test("resolveRevenueCatProductId: returns null (not a default/guess) when unconfigured", () => {
  assert.equal(resolveRevenueCatProductId("monthly", "auto", () => undefined), null);
});

// --- Idempotent payment identifiers ---------------------------------------
//
// Regression coverage for the December 2026 duplicate-transaction
// incident: a backfill/correction script invented a fresh identifier each
// run instead of deriving the same one the live webhook would, creating a
// second RevenueCat transaction for the same real-world charge.

test("subscriptionPaymentIdentifier: same subscription + charge always derives the same identifier (replayed webhook)", () => {
  const a = subscriptionPaymentIdentifier("kelviq-sub-abc", "charge-1");
  const b = subscriptionPaymentIdentifier("kelviq-sub-abc", "charge-1");
  assert.equal(a, b);
});

test("subscriptionPaymentIdentifier: a genuine renewal (new chargeId) gets a distinct identifier", () => {
  const initial = subscriptionPaymentIdentifier("kelviq-sub-abc", "charge-1");
  const renewal = subscriptionPaymentIdentifier("kelviq-sub-abc", "charge-2");
  assert.notEqual(initial, renewal);
});

test("subscriptionPaymentIdentifier: different subscriptions never collide even with the same chargeId", () => {
  const a = subscriptionPaymentIdentifier("kelviq-sub-abc", "charge-1");
  const b = subscriptionPaymentIdentifier("kelviq-sub-xyz", "charge-1");
  assert.notEqual(a, b);
});

test("oneTimePurchasePaymentIdentifier: stable across repeated backfill/correction runs for the same order", () => {
  const a = oneTimePurchasePaymentIdentifier("kelviq-order-1");
  const b = oneTimePurchasePaymentIdentifier("kelviq-order-1");
  assert.equal(a, b);
});

test("refundPaymentIdentifier: stable for the same refund, distinct from the original charge's identifier", () => {
  const charge = subscriptionPaymentIdentifier("kelviq-sub-abc", "charge-1");
  const refundA = refundPaymentIdentifier("kelviq-sub-abc", "refund-1");
  const refundB = refundPaymentIdentifier("kelviq-sub-abc", "refund-1");
  assert.equal(refundA, refundB);
  assert.notEqual(refundA, charge);
});

test("buildOneTimePurchaseCorrection: requires a payment (not nullable) -- a payment-only resend is silently ignored by RevenueCat for one-time purchases", () => {
  const purchase: RevenueCatOneTimePurchase = {
    customerId: "user-123",
    sourcePurchaseIdentifier: "kelviq-order-1",
    sourceProductIdentifier: "minimal_pro_onetime_monthly",
    status: "owned",
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
  const payment: RevenueCatPayment = {
    sourceSubscriptionIdentifier: "kelviq-order-1",
    paymentIdentifier: oneTimePurchasePaymentIdentifier("kelviq-order-1"),
    processedAt: "2026-01-01T00:00:00.000Z",
    gross: 0.62,
    currency: "USD",
  };
  const body = buildOneTimePurchaseCorrection(purchase, payment);
  // The purchase object is always present -- a correction can never be
  // payment-only, which is exactly what RevenueCat silently ignores.
  assert.notEqual(body.purchase, null);
  assert.notEqual(body.payment, null);
  assert.equal(body.purchase?.updated_at, "2026-01-02T00:00:00.000Z");
  assert.equal((body.payment as any).amount_in_local_currency.gross, 0.62);
});

test("repeated correction with the same derived identifier and amount is a no-op replay, not a new transaction key", () => {
  // Simulates running the same correction script twice against the same
  // charge -- the identifier it derives must not change between runs.
  const run1 = subscriptionPaymentIdentifier("kelviq-sub-abc", "charge-1");
  const run2 = subscriptionPaymentIdentifier("kelviq-sub-abc", "charge-1");
  assert.equal(run1, run2);
});

// --- Authoritative payout via invoice.paid + Kelviq's Transaction API ----
//
// Regression coverage for: "fix future logic to use authoritative payout,
// not the fee estimate" -- subscription.created/order events now grant
// entitlement only; invoice.paid is the only path that ever posts a
// RevenueCat payment, and only once Kelviq's own transaction confirms
// status "success".

test("buildSubscriptionPaymentOnly: posts a payment with no purchase object (purchase already exists from subscription.created)", () => {
  const body = buildSubscriptionPaymentOnly(samplePayment);
  assert.equal(body.purchase, null);
  assert.equal(body.payment?.object, "external_subscription_payment");
  assert.equal(body.payment?.payment_identifier, "kelviq-charge-xyz");
});

test("kelviqTransactionToPayout: maps Kelviq's Transaction API fields 1:1 onto KelviqNetPayout", () => {
  const payout = kelviqTransactionToPayout({
    netPayout: 0.23,
    morFee: 0.93,
    collectedTax: 0,
    amountTotal: 1.16,
    currency: "USD",
    status: "success",
  });
  assert.deepEqual(payout, { gross: 1.16, fee: 0.93, tax: 0, net: 0.23, currency: "USD" });
});

test("fetchKelviqTransaction: calls GET /api/v1/transaction/{id}/ with a bearer token and returns the parsed fields", async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: any) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} });
    return new Response(
      JSON.stringify({ netPayout: 96, morFee: 4, collectedTax: 0, amountTotal: 100, currency: "USD", status: "success" }),
      { status: 200 },
    );
  }) as typeof fetch;
  try {
    const tx = await fetchKelviqTransaction("test-key", "txn-123", "https://api.kelviq.com");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.kelviq.com/api/v1/transaction/txn-123/");
    assert.equal(calls[0].headers.Authorization, "Bearer test-key");
    assert.equal(tx.netPayout, 96);
    assert.equal(tx.status, "success");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetchKelviqTransaction: throws KelviqApiError on a non-2xx response instead of returning fabricated data", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("not found", { status: 404 })) as typeof fetch;
  try {
    await assert.rejects(() => fetchKelviqTransaction("test-key", "missing-txn", "https://api.kelviq.com"), KelviqApiError);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("subscriptionPaymentIdentifier derived from a transaction_id is stable across a redelivered invoice.paid webhook (replay)", () => {
  // invoice.paid can be redelivered by Kelviq (retries, dashboard resend).
  // The identifier must be identical on every delivery of the SAME
  // transaction_id so RevenueCat never sees it as a new payment.
  const first = subscriptionPaymentIdentifier("kelviq-sub-abc", "txn-123");
  const redelivered = subscriptionPaymentIdentifier("kelviq-sub-abc", "txn-123");
  assert.equal(first, redelivered);
});

test("subscriptionPaymentIdentifier: a renewal invoice.paid (new transaction_id) never collides with the initial charge's identifier", () => {
  const initialCharge = subscriptionPaymentIdentifier("kelviq-sub-abc", "txn-initial");
  const renewalCharge = subscriptionPaymentIdentifier("kelviq-sub-abc", "txn-renewal");
  assert.notEqual(initialCharge, renewalCharge);
});
