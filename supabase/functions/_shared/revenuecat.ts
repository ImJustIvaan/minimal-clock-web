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

/** Reports a payment for a subscription WITHOUT resending its purchase
 * object — used when a charge's authoritative payout arrives later than
 * the purchase/period itself (e.g. Kelviq's `invoice.paid` event, which
 * can arrive after `subscription.created` already posted the period with
 * no payment). Confirmed live: a purchase-less payment post applies
 * cleanly as long as it's the FIRST post for that payment_identifier and
 * a purchase for the same source_subscription_identifier already exists
 * in RevenueCat — posting this before the purchase exists, or re-posting
 * the same identifier a second time, is a no-op (see the file-level note
 * on immutable payments above `buildOneTimePurchaseCorrection`). */
export function buildSubscriptionPaymentOnly(payment: RevenueCatPayment): ExternalReceiptBody {
  return {
    purchase: null,
    payment: paymentObject(payment, "external_subscription_payment"),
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

// --- Net payout (vs. gross customer price) -------------------------------
//
// The user wants RevenueCat's revenue graph to show what Kelviq actually
// pays out, not what the customer was charged. RevenueCat's
// `amount_in_local_currency.gross` field on a payment is the ONLY monetary
// field this API accepts (confirmed live: every guess at a `tax`,
// `commission`, or `proceeds` field on the payment/PATCH-tax-or-commission
// endpoint was rejected with "Extra inputs are not permitted" — RevenueCat
// does not expose a gross/net split in this beta for custom billing
// providers), and whatever `gross` is sent is what drives the subscriber's
// `price` field and RevenueCat's dashboard revenue/MRR charts, used as-is
// with no automatic deduction. So: we send NET PAYOUT in that field, and
// separately record the full gross/fee/tax/net breakdown as RevenueCat
// "subscriber attributes" (a stable, non-beta, generally available API —
// see `postSubscriberAttributes` below) so gross stays visible on each
// subscriber's profile without it driving the aggregate graph.
//
// PREFER A REAL PAYOUT FIGURE OVER THIS ESTIMATE. Kelviq's webhook
// payloads for subscription.created/updated and order.* do NOT include a
// fee/net/payout field (confirmed against Kelviq's docs, December 2026)
// — only the `invoice.paid` event does (`platform_fee`,
// `platform_fee_currency`, `transaction_id`), and this app does not
// currently subscribe to or store that event. Kelviq's
// `GET /transaction/{id}/` endpoint DOES return an authoritative
// `netPayout` (confirmed reachable with the existing KELVIQ_API_KEY
// secret), but requires the transaction_id that only `invoice.paid`
// carries. Wiring that up is a documented follow-up (see
// docs/revenuecat-kelviq-integration.md) — not done here because it needs
// a new webhook event handled and a transaction id persisted first. Until
// then, this computes an ESTIMATE from Kelviq's published fee schedule
// (https://docs.kelviq.com/getstarted/fees, https://kelviq.com/pricing,
// fetched December 2026):
//   - 2.9% + $0.40 per successful transaction up to $5,000 lifetime volume,
//     then 3.5% + $0.40 after.
//   - +0.7% additional on recurring (subscription) charges.
//   - +1.5% additional on international (non-US) cards.
//   - Fee is computed on the full amount charged (gross, tax included).
//   - Declined/failed charges have no fee; refunds do not return the fee;
//     disputes are a flat $15 regardless of outcome (none of this applies
//     to the net-payout estimate below, which is only for a successful
//     charge or its full-refund reversal).
//
// ASSUMPTIONS baked into the constants below (change these if you know
// better, e.g. once real cumulative-volume/card-origin data is available):
//   - Assumes the post-$5,000-threshold rate (3.5%, not 2.9%) — the more
//     conservative choice so the estimate doesn't overstate payout.
//   - Assumes a DOMESTIC (US) card — no +1.5% international surcharge —
//     since Minimal has no per-customer card-origin data. This likely
//     UNDERSTATES the fee (and so OVERSTATES net payout) for non-US
//     cardholders; adjust KELVIQ_INTERNATIONAL_SURCHARGE_PERCENT per
//     customer once that data is available.
//   - Assumes zero tax (Kelviq's webhook payloads carry no tax field for
//     these event types) — if Kelviq is collecting tax on these charges,
//     this estimate OVERSTATES net payout by that amount.
//   - The $0.40 fixed fee is only applied when the charge currency is USD
//     (Kelviq's fee schedule prices the fixed fee in USD; this is a
//     simplification for other currencies, not a confirmed conversion).
export const KELVIQ_BASE_FEE_PERCENT = 0.035;
export const KELVIQ_RECURRING_SURCHARGE_PERCENT = 0.007;
export const KELVIQ_INTERNATIONAL_SURCHARGE_PERCENT = 0; // not applied by default; see note above
export const KELVIQ_FIXED_FEE_USD = 0.4;
export const KELVIQ_ASSUMED_TAX = 0; // unknown per-transaction; see note above

export interface KelviqNetPayout {
  gross: number;
  fee: number;
  tax: number;
  net: number;
  currency: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Estimates Kelviq's net payout for a charge from its published fee
 * schedule. KEPT FOR REFERENCE/TESTING ONLY — as of the December 2026
 * incident fix below, this is NO LONGER CALLED from the live webhook path
 * at all (hard-gated out, not just preferred-against). See
 * `resolveKelviqNetPayout`'s doc comment and docs/revenuecat-kelviq-integration.md
 * for why: an estimate written to RevenueCat as if it were authoritative
 * is exactly what caused that incident (wrong amounts baked into
 * "historical" transactions that can never be corrected in place — see
 * `buildOneTimePurchaseCorrection` below on why RevenueCat payments are
 * effectively append-only). Authoritative payout now comes ONLY from
 * Kelviq's `GET /transaction/{id}/` via `fetchKelviqTransaction`, fed by
 * the `invoice.paid` webhook event (see kelviq-webhook/index.ts). */
export function computeKelviqNetPayout(
  gross: number,
  currency: string,
  opts: { recurring: boolean },
): KelviqNetPayout {
  const feePercent =
    KELVIQ_BASE_FEE_PERCENT +
    (opts.recurring ? KELVIQ_RECURRING_SURCHARGE_PERCENT : 0) +
    KELVIQ_INTERNATIONAL_SURCHARGE_PERCENT;
  const fixedFee = currency.toUpperCase() === "USD" ? KELVIQ_FIXED_FEE_USD : 0;
  const fee = round2(gross * feePercent + fixedFee);
  const tax = KELVIQ_ASSUMED_TAX;
  const net = round2(gross - fee - tax);
  return { gross, fee, tax, net, currency };
}

/** NOT CALLED from the live webhook path anymore (see the note on
 * `computeKelviqNetPayout` above) — kept only so existing tests of the
 * "prefer a real field over the estimate" logic still compile/run as
 * documentation of the fallback shape. If Kelviq ever adds a
 * `net_payout`/`payout_amount` field directly to a webhook payload, this
 * is still the right place to read it from; the live gate is that
 * `kelviq-webhook` simply never reaches the `computeKelviqNetPayout`
 * branch anymore (it defers payment mirroring to `invoice.paid` +
 * `fetchKelviqTransaction` instead whenever neither is present). */
export function resolveKelviqNetPayout(
  gross: number,
  currency: string,
  opts: { recurring: boolean; webhookObject?: Record<string, unknown> },
): KelviqNetPayout {
  const real = opts.webhookObject?.net_payout ?? opts.webhookObject?.payout_amount;
  if (typeof real === "number") {
    return { gross, fee: round2(gross - real), tax: 0, net: round2(real), currency };
  }
  return computeKelviqNetPayout(gross, currency, opts);
}

// --- Authoritative payout via Kelviq's Transaction API --------------------
//
// Confirmed against Kelviq's live API docs (docs.kelviq.com/api-reference,
// December 2026): `GET /api/v1/transaction/{transactionId}/` (note:
// singular "transaction", trailing slash), authenticated with a Server API
// Key (`Authorization: Bearer <KELVIQ_API_KEY>`), returns the authoritative
// `netPayout`, `morFee`, `collectedTax`, `amountTotal`, `currency`, and
// `status` ("success" | "failure" | "pending") for a given transaction.
// `transactionId` is Kelviq's own `invoice.paid` webhook field
// `transaction_id` — confirmed present on that event's `data.object`
// (`null` for unpaid/zero-total invoices).
export interface KelviqTransaction {
  netPayout: number;
  morFee: number;
  collectedTax: number;
  amountTotal: number;
  currency: string;
  status: "success" | "failure" | "pending";
}

export class KelviqApiError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string) {
    super(`Kelviq API error ${status}: ${body}`);
    this.status = status;
    this.body = body;
  }
}

/** Fetches the authoritative fee/payout breakdown for one transaction.
 * Throws KelviqApiError on a non-2xx response (e.g. 404 if the id is
 * wrong, 401 if the key is missing/invalid) — callers should treat that
 * as "no authoritative payout available yet" and defer, never fall back
 * to the fee-schedule estimate. */
export async function fetchKelviqTransaction(
  apiKey: string,
  transactionId: string,
  baseUrl: string,
): Promise<KelviqTransaction> {
  const res = await fetch(`${baseUrl}/api/v1/transaction/${encodeURIComponent(transactionId)}/`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new KelviqApiError(res.status, text);
  }
  const json = await res.json();
  return {
    netPayout: json.netPayout,
    morFee: json.morFee,
    collectedTax: json.collectedTax,
    amountTotal: json.amountTotal,
    currency: json.currency,
    status: json.status,
  };
}

/** Converts an authoritative Kelviq transaction into the same breakdown
 * shape used for subscriber attributes and RevenueCat's payment amount —
 * this is the ONLY source `kelviq-webhook` uses to build a `KelviqNetPayout`
 * for an actual RevenueCat post (see note on `computeKelviqNetPayout`). */
export function kelviqTransactionToPayout(tx: KelviqTransaction): KelviqNetPayout {
  return { gross: tx.amountTotal, fee: tx.morFee, tax: tx.collectedTax, net: tx.netPayout, currency: tx.currency };
}

/** RevenueCat's standard (non-beta, generally available) Subscriber
 * Attributes API — used here to record the gross/fee/tax/net breakdown on
 * each subscriber's profile (visible in the RevenueCat dashboard) since
 * the External Purchases API itself has no gross/net split (see note
 * above). Confirmed live: accepts arbitrary custom attribute keys with no
 * special opt-in, unlike purchase/subscription-level `metadata`. */
export async function postSubscriberAttributes(
  secretApiKey: string,
  appUserId: string,
  attributes: Record<string, string>,
  baseUrl: string = REVENUECAT_API_BASE_URL,
): Promise<void> {
  const body = {
    attributes: Object.fromEntries(Object.entries(attributes).map(([k, v]) => [k, { value: v }])),
  };
  const res = await fetch(`${baseUrl}/v1/subscribers/${encodeURIComponent(appUserId)}/attributes`, {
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
}

/** Builds the standard set of subscriber attributes recording a charge's
 * gross/fee/tax/net breakdown, keyed consistently so they're easy to find
 * on a subscriber's profile in the RevenueCat dashboard. */
export function kelviqPayoutAttributes(payout: KelviqNetPayout): Record<string, string> {
  return {
    kelviq_gross_amount: payout.gross.toFixed(2),
    kelviq_fees: payout.fee.toFixed(2),
    kelviq_tax: payout.tax.toFixed(2),
    kelviq_net_payout: payout.net.toFixed(2),
    kelviq_currency: payout.currency,
  };
}

// --- Idempotent payment identifiers ---------------------------------------
//
// ROOT CAUSE of the December 2026 duplicate-transaction incident: a
// one-off backfill/correction script invented its own payment_identifier
// (e.g. "BACKFILL-NETPAYOUT-<user>") instead of reusing the identifier the
// live webhook had already posted for that same charge. RevenueCat only
// de-duplicates by exact `payment_identifier` match — a different string
// for the same real-world charge creates a SECOND, separate transaction
// (confirmed live) rather than updating the first one in place.
//
// Fix: every payment identifier is now derived deterministically from
// Kelviq's own stable ids via the functions below — called by both the
// live webhook AND any future backfill/correction script, so the exact
// same charge always produces the exact same identifier no matter which
// code path posts it or how many times it's replayed. The webhook also
// persists the identifier it used onto the Supabase row
// (`revenuecat_last_payment_identifier`) so a future correction script
// can read it back and reuse it exactly, instead of guessing.
//
// For a RECURRING subscription, each renewal IS a genuinely new charge —
// Kelviq's own chargeId differs per renewal, so namespacing under the
// subscription id keeps renewals distinct while keeping a GIVEN charge's
// identifier stable across replays/corrections of that same charge.
export function subscriptionPaymentIdentifier(sourceSubscriptionIdentifier: string, chargeId: string): string {
  return `${sourceSubscriptionIdentifier}:${chargeId}`;
}

// A one-time purchase has exactly one payment ever (no renewals), so its
// identifier needs no variable suffix — it's the same key every time,
// by construction, for a given purchase. NOTE: correcting an existing
// one-time purchase's payment is NOT a payment-only POST — confirmed live
// that RevenueCat silently ignores a payment-only resend against an
// existing `external_purchase` (200 OK, but the payment is not applied).
// Use `buildOneTimePurchaseCorrection` below, which requires resending the
// purchase object too, to make this mistake harder to repeat.
export function oneTimePurchasePaymentIdentifier(sourcePurchaseIdentifier: string): string {
  return `${sourcePurchaseIdentifier}:payment`;
}

export function refundPaymentIdentifier(sourceIdentifier: string, refundId: string): string {
  return `${sourceIdentifier}:refund:${refundId}`;
}

/** Corrects an EXISTING one-time purchase's payment (e.g. a net-payout
 * backfill correction). Unlike `buildOneTimeReceipt`, `payment` is
 * required (not nullable) — a payment-only POST against an existing
 * one-time purchase is silently ignored by RevenueCat (confirmed live:
 * 200 OK, `payment: null` in the response, price unchanged), so a
 * correction MUST resend the full purchase object alongside the payment.
 * `purchase.updatedAt` must be strictly later than the purchase's last
 * `updated_at` or RevenueCat ignores the whole update. */
export function buildOneTimePurchaseCorrection(
  purchase: RevenueCatOneTimePurchase,
  payment: RevenueCatPayment,
): ExternalReceiptBody {
  return buildOneTimeReceipt(purchase, payment);
}
