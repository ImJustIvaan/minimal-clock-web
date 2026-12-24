// Shared helpers for reporting Kelviq payment events to RevenueCat's
// External Purchases API ("Build your own" custom billing provider
// integration, currently in beta).
//
// Docs used (fetched December 2026 — this is a beta API and may change):
//   https://www.revenuecat.com/docs/web/external-stores/overview
//   https://www.revenuecat.com/docs/web/external-stores/external-purchases-api/overview
//   https://www.revenuecat.com/docs/web/external-stores/external-purchases-api/subscription-integration
//   https://www.revenuecat.com/docs/web/external-stores/external-purchases-api/limitations
//   https://www.revenuecat.com/docs/web/external-stores/external-purchases-api/backfills
//   https://www.revenuecat.com/docs/web/external-stores/external-checkouts/overview
//
// There is ONE endpoint for every lifecycle event (initial purchase,
// renewal, cancellation, expiration, refund, billing issue, extension) —
// which event fires is inferred by RevenueCat from the fields you send,
// not from a `type` field you set yourself. See `kelviqEventToReceipt()`
// below for how each Kelviq webhook event maps to a request body.
//
// Auth: Authorization: Bearer <REVENUECAT_SECRET_API_KEY> (the "Secret API
// Key" shown on the custom billing provider's config page under
// Project > Web in the RevenueCat dashboard — NOT the public key).

export const REVENUECAT_API_BASE_URL =
  (globalThis as any).Deno?.env.get("REVENUECAT_API_BASE_URL") ?? "https://api.revenuecat.com";

export interface RevenueCatPeriod {
  /** RevenueCat's own "App User ID" for this person. Must be the SAME id
   * used everywhere else RevenueCat identifies this user (e.g. what the
   * mobile app's Purchases SDK calls `.logIn()` with) — for Minimal apps,
   * that's the Supabase user id, same as Kelviq's own `customerId`. */
  customerId: string;
  /** Your own provider's subscription id. Must stay IDENTICAL across
   * renewals of the same subscription — RevenueCat uses it to tie
   * renewal/cancellation events back to the original purchase. For a
   * recurring Kelviq subscription, use the Kelviq subscription id. For a
   * one-time purchase, use the Kelviq order/payment id (there's no
   * subscription object to reuse). */
  sourceSubscriptionIdentifier: string;
  /** The product identifier AS CONFIGURED IN REVENUECAT's dashboard — not
   * Kelviq's own plan identifier. Map Kelviq plan -> RC product id via the
   * REVENUECAT_PRODUCT_ID_* env vars (see README). */
  sourceProductIdentifier: string;
  currentPeriodStartsAt: string; // ISO 8601
  currentPeriodEndsAt: string; // ISO 8601
  givesAccess: boolean;
  status: "trialing" | "active" | "in_grace_period" | "in_billing_retry" | "expired";
  autoRenewalStatus?: "will_renew" | "will_not_renew" | "unknown";
  /** ISO 8601. Updates to the SAME period must use a strictly later
   * updated_at than any previous post for it, or RevenueCat ignores the
   * update. For a brand-new period, this can equal currentPeriodStartsAt. */
  updatedAt: string;
  environment?: "production" | "sandbox";
}

export interface RevenueCatPayment {
  sourceSubscriptionIdentifier: string;
  /** Unique per charge/refund — used by RevenueCat for de-duplication, so
   * retries of the same webhook delivery are safe. Use Kelviq's own
   * payment/transaction id; for a refund, Kelviq's refund id (NOT the
   * original payment id again). */
  paymentIdentifier: string;
  processedAt: string; // ISO 8601
  /** Decimal amount, e.g. 9.99. Negative for a refund. */
  gross: number;
  currency: string; // ISO 4217, e.g. "USD" or "INR"
  paymentMethod?: string; // e.g. "card", "upi"
}

export interface ExternalReceiptBody {
  purchase: Record<string, unknown> | null;
  payment: Record<string, unknown> | null;
}

function purchaseObject(period: RevenueCatPeriod, kind: "external_subscription" | "external_purchase") {
  return {
    object: kind,
    customer_id: period.customerId,
    source_subscription_identifier: period.sourceSubscriptionIdentifier,
    source_product_identifier: period.sourceProductIdentifier,
    updated_at: period.updatedAt,
    current_period_starts_at: period.currentPeriodStartsAt,
    current_period_ends_at: period.currentPeriodEndsAt,
    gives_access: period.givesAccess,
    status: period.status,
    environment: period.environment ?? "production",
    ...(period.autoRenewalStatus ? { auto_renewal_status: period.autoRenewalStatus } : {}),
  };
}

function paymentObject(payment: RevenueCatPayment, kind: "external_subscription_payment" | "external_purchase_payment") {
  return {
    object: kind,
    source_subscription_identifier: payment.sourceSubscriptionIdentifier,
    payment_identifier: payment.paymentIdentifier,
    processed_at: payment.processedAt,
    amount_in_local_currency: {
      gross: payment.gross,
      currency: payment.currency,
    },
    ...(payment.paymentMethod ? { payment_method: payment.paymentMethod } : {}),
  };
}

/** A recurring subscription's initial purchase, renewal, cancellation,
 * expiration, or billing-issue period — with its payment, if any (a
 * trial period has none). */
export function buildSubscriptionReceipt(period: RevenueCatPeriod, payment: RevenueCatPayment | null): ExternalReceiptBody {
  return {
    purchase: purchaseObject(period, "external_subscription"),
    payment: payment ? paymentObject(payment, "external_subscription_payment") : null,
  };
}

/** A one-time (non-recurring) purchase. CONFIRMED against a live API
 * response (December 2026): `external_purchase` is NOT period-shaped like
 * `external_subscription` — RevenueCat rejects
 * `source_subscription_identifier`, `current_period_starts_at`,
 * `current_period_ends_at`, `gives_access`, and `auto_renewal_status` on
 * this object type ("extra fields not permitted"), and requires
 * `source_purchase_identifier` instead of `source_subscription_identifier`,
 * with `status` restricted to `"owned"` or `"refunded"` (access duration
 * for a one-time product is governed by the product's own configuration
 * in the RevenueCat dashboard, not by fields in this payload). */
export interface RevenueCatOneTimePurchase {
  customerId: string;
  sourcePurchaseIdentifier: string;
  sourceProductIdentifier: string;
  status: "owned" | "refunded";
  updatedAt: string;
  environment?: "production" | "sandbox";
}

export function buildOneTimeReceipt(purchase: RevenueCatOneTimePurchase, payment: RevenueCatPayment | null): ExternalReceiptBody {
  return {
    purchase: {
      object: "external_purchase",
      customer_id: purchase.customerId,
      source_purchase_identifier: purchase.sourcePurchaseIdentifier,
      source_product_identifier: purchase.sourceProductIdentifier,
      status: purchase.status,
      updated_at: purchase.updatedAt,
      environment: purchase.environment ?? "production",
    },
    payment: payment ? paymentObject(payment, "external_purchase_payment") : null,
  };
}

/** A refund against an existing purchase: no new `purchase`, just a
 * negative-`gross` payment with its own payment_identifier (the refund's
 * own id, not the original payment's id). A partial refund fires no
 * RevenueCat event; a full refund that zeroes the balance fires
 * CANCELLATION. */
export function buildRefundReceipt(
  sourceSubscriptionIdentifier: string,
  refundPaymentIdentifier: string,
  processedAt: string,
  grossRefunded: number,
  currency: string,
  kind: "external_subscription_payment" | "external_purchase_payment" = "external_subscription_payment",
): ExternalReceiptBody {
  return {
    purchase: null,
    payment: paymentObject(
      {
        sourceSubscriptionIdentifier,
        paymentIdentifier: refundPaymentIdentifier,
        processedAt,
        gross: -Math.abs(grossRefunded),
        currency,
      },
      kind,
    ),
  };
}

export class RevenueCatApiError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string) {
    super(`RevenueCat API error ${status}: ${body}`);
    this.status = status;
    this.body = body;
  }
}

/** POSTs one receipt to RevenueCat's External Purchases API. Throws
 * RevenueCatApiError on a non-2xx response; callers should catch and log
 * rather than let an exception escape a webhook handler, since Kelviq
 * will retry the whole webhook delivery on an unhandled error and you
 * don't want a RevenueCat hiccup to make Kelviq retry a Supabase write
 * that already succeeded. */
export async function postExternalReceipt(
  secretApiKey: string,
  body: ExternalReceiptBody,
  baseUrl: string = REVENUECAT_API_BASE_URL,
): Promise<Response> {
  const res = await fetch(`${baseUrl}/v1/receipts/external`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new RevenueCatApiError(res.status, text);
  }
  return res;
}

/** Looks up the RevenueCat product identifier to use for a given Kelviq
 * plan + billing mode, from env vars. Returns null (and logs) if the
 * mapping isn't configured, so a missing env var fails loudly instead of
 * silently reporting the wrong product. */
export function resolveRevenueCatProductId(
  plan: "monthly" | "yearly",
  billingMode: "auto" | "manual",
  getEnv: (name: string) => string | undefined,
): string | null {
  const key =
    billingMode === "manual"
      ? plan === "yearly"
        ? "REVENUECAT_PRODUCT_ID_ONETIME_YEARLY"
        : "REVENUECAT_PRODUCT_ID_ONETIME_MONTHLY"
      : plan === "yearly"
        ? "REVENUECAT_PRODUCT_ID_YEARLY"
        : "REVENUECAT_PRODUCT_ID_MONTHLY";
  return getEnv(key) ?? null;
}
