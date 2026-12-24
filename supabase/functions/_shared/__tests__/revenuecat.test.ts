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
  buildOneTimeReceipt,
  buildRefundReceipt,
  buildSubscriptionReceipt,
  resolveRevenueCatProductId,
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
