# Kelviq → RevenueCat integration (custom billing provider, beta)

Mirrors Kelviq subscription/payment events into RevenueCat via RevenueCat's
own **External Purchases API** — the same mechanism RevenueCat's partner
integrations (e.g. Dodo Payments) use, except here *we* maintain the
integration ("Build your own" rather than "Built by partners"). This makes
Kelviq (web) purchases visible as active entitlements to anything using
RevenueCat's SDK — e.g. a mobile app checking `Purchases.shared.getCustomerInfo()`.

**Status: LIVE in production**, deployed to Supabase project
`mdnabqsrlsxioerlqeiw` (`kelviq-webhook`, currently version 18). Secrets are
set, the mirror has been live-tested, and the 3 existing Kelviq subscribers
have been backfilled into RevenueCat, including a net-payout price
correction (see "Net payout vs. gross" below).

## What was built

| File | Purpose |
|---|---|
| `supabase/functions/_shared/revenuecat.ts` | Payload builders for RevenueCat's `/v1/receipts/external` endpoint (subscription purchases, one-time purchases, refunds), the Kelviq-plan → RevenueCat-product-id lookup, the net-payout estimator, and the Subscriber Attributes helper (see below). |
| `supabase/functions/_shared/__tests__/revenuecat.test.ts` | Unit tests (16 tests, all passing — run with `node --experimental-strip-types --test supabase/functions/_shared/__tests__/revenuecat.test.ts`). |
| `supabase/functions/kelviq-webhook/index.ts` | The live, deployed webhook handler. Behavior for the Supabase `subscriptions` table is unchanged — it additionally mirrors every event (subscription created/updated/cancelled, one-time purchase, refund) to RevenueCat, best-effort (a RevenueCat failure is logged, never allowed to fail the webhook response or affect the Supabase write). |
| `supabase/functions/kelviq-external-checkout/index.ts` | Implements RevenueCat's **External Checkouts** beta — the redirect target RevenueCat sends a browser to when someone buys through a RevenueCat-powered paywall. |
| `supabase/functions/_scripts/backfill-revenuecat.ts` | Reference/documentation copy of the backfill logic. The actual backfill (and its net-payout correction) was run as a disposable, token-gated Edge Function instead, since this session never has local access to `SUPABASE_SERVICE_ROLE_KEY` / `REVENUECAT_SECRET_API_KEY` — see "Backfill result" below. |

## How the event mapping works

RevenueCat's beta has **one endpoint for every lifecycle event** —
`POST /v1/receipts/external` — and infers which event fires (INITIAL_PURCHASE,
RENEWAL, CANCELLATION, EXPIRATION, BILLING_ISSUE, SUBSCRIPTION_EXTENDED) from
the fields in the body, not from a `type` you set. `kelviq-webhook` builds
the right shape per Kelviq event:

- `subscription.created` / `subscription.updated` → a period with
  `status: "active"` (or `"expired"` if Kelviq's own status is `"canceled"`),
  `auto_renewal_status` reflecting whether it'll renew, and — only on
  `subscription.created` — a payment object (amount = **net payout**, see
  below).
- `subscription.cancelled` → a period with `status: "expired"`,
  `gives_access: false`, `auto_renewal_status: "will_not_renew"`.
- One-time (UPI) purchase (`metadata.billing_mode === "manual"`) → an
  `external_purchase` with a fixed-duration period (30/365 days, access
  governed entirely by the RevenueCat product's own configured duration, not
  by any field in this payload — confirmed live, see "Live schema
  corrections" below).
- Refund events → reports a negative payment (full gross, not gross-minus-fee
  — see below) against the original purchase/subscription identifier.
  **Not fully confirmed against Kelviq's real event names** — see "Known
  gaps" below.

## Net payout vs. gross customer price

The user receives Kelviq's gross charge **minus Kelviq's merchant-of-record
fee and tax**, not the full amount the customer paid. RevenueCat's revenue
graph is driven entirely by `payment.amount_in_local_currency.gross` — the
only monetary field this beta API accepts (confirmed live: every guess at a
`tax`, `commission`, or `proceeds` field, on both the payment object and a
PATCH to it, was rejected with `"Extra inputs are not permitted"` naming each
field). So **this field is set to net payout, not gross**, and the full
breakdown is recorded separately so gross stays visible.

**Where the payout number comes from (as of the December 2026 fix below):**

**Authoritative only — the fee-schedule estimate is no longer used live.**
`subscription.created`/`subscription.updated` and the one-time order events
now grant entitlement only (purchase/period, no payment). The ONLY place a
RevenueCat payment is ever posted is the `invoice.paid` webhook handler in
`kelviq-webhook/index.ts`:

1. Kelviq fires `invoice.paid` once per paid invoice (initial charge AND
   every renewal), carrying a `transaction_id` on `data.object` (`null` for
   unpaid/zero-total invoices).
2. The handler calls `fetchKelviqTransaction()` →
   `GET /api/v1/transaction/{transactionId}/` (confirmed path: singular
   "transaction", trailing slash) with the `KELVIQ_API_KEY` secret, which
   returns the authoritative `netPayout`, `morFee`, `collectedTax`,
   `amountTotal`, `currency`, and `status` ("success"|"failure"|"pending").
3. Only if `status === "success"` is a RevenueCat payment posted, using
   `kelviqTransactionToPayout()`'s 1:1 mapping of those fields. If the
   transaction isn't fetchable yet, or isn't `"success"`, the handler logs
   and returns WITHOUT posting anything — entitlement was already granted,
   so the user keeps access either way; the payment mirror is simply
   deferred until a real `invoice.paid` redelivery or manual Kelviq
   dashboard resend.
4. The `transaction_id` is persisted on the `subscriptions` row
   (`kelviq_transaction_id` column) for traceability/manual reconciliation.

`computeKelviqNetPayout()`/`resolveKelviqNetPayout()` (the old fee-schedule
estimate, documented below for history) are **kept in the source only for
existing test coverage** — `kelviq-webhook` never calls them anymore. Writing
an estimate to RevenueCat as if it were authoritative is what caused the
December 2026 duplicate-transaction incident (see "Backfill result" below):
RevenueCat payments are effectively append-only (confirmed live — reposting
the same `payment_identifier` to change an amount is silently ignored, and a
new identifier creates a second, visible duplicate transaction instead of
correcting the first), so a wrong amount posted once could never be fixed in
place short of deleting and recreating the whole subscriber.

<details>
<summary>Old fee-schedule estimate (historical, not called live)</summary>

`computeKelviqNetPayout()` estimated the payout from Kelviq's published fee
schedule (fetched December 2026):
   - `docs.kelviq.com/getstarted/fees`: 2.9% + $0.40 per successful
     transaction up to $5,000 lifetime cumulative volume, then 3.5% + $0.40
     after; +0.7% additional on recurring (subscription) charges; +1.5%
     additional on international (non-US) cards; fee computed on the full
     gross amount (tax included); refunds do NOT return the original fee.
   - `kelviq.com/pricing`: same base rate structure.

   The named, adjustable constants in `_shared/revenuecat.ts`:
   ```
   KELVIQ_BASE_FEE_PERCENT = 0.035            // assumes POST-$5,000 rate (conservative)
   KELVIQ_RECURRING_SURCHARGE_PERCENT = 0.007 // only for subscriptions
   KELVIQ_INTERNATIONAL_SURCHARGE_PERCENT = 0 // NOT applied (no per-customer card-origin data)
   KELVIQ_FIXED_FEE_USD = 0.4                 // only applied for USD charges
   KELVIQ_ASSUMED_TAX = 0                      // Kelviq's webhook payloads carry no tax field
   ```

</details>

**Worked examples** (USD, recurring unless noted):

| Charge | Gross | Fee | Tax | Net payout |
|---|---|---|---|---|
| Monthly subscription | $1.16 | $0.45 (3.5%+0.7% + $0.40) | $0.00 | **$0.71** |
| Yearly subscription | $11.68 | $0.89 (4.2% + $0.40) | $0.00 | **$10.79** |
| One-time (non-recurring) monthly | $1.16 | $0.44 (3.5% + $0.40, no recurring surcharge) | $0.00 | **$0.72** |

(All three confirmed by the test suite's worked-example assertions.)

**How gross stays visible — Subscriber Attributes:** since the External
Purchases API has no gross/tax/commission/proceeds split to use instead, the
full breakdown is posted via RevenueCat's **Subscriber Attributes API**
(`POST /v1/subscribers/{app_user_id}/attributes`) — a separate, stable,
non-beta, generally-available endpoint (confirmed live, needs no special
opt-in, unlike purchase-level `metadata`). Every mirrored charge or refund
sets:

```
kelviq_gross_amount   e.g. "1.16"
kelviq_fees            e.g. "0.45"
kelviq_tax             e.g. "0.00"
kelviq_net_payout      e.g. "0.71"
kelviq_currency         e.g. "USD"
```

**Exactly how this appears in the RevenueCat dashboard, field by field:**

- **Revenue / MRR charts (the big graph)**: driven by `payment.amount_in_local_currency.gross`
  as sent to the API — which this integration sets to **net payout**. Live-confirmed:
  a $1.16 monthly test charge produced `subscriber.subscriptions["kelviq-clock-monthly"].price.amount = 0.71`
  (not 1.16).
- **A subscriber's profile page → Attributes section**: shows the full
  breakdown as plain key/value pairs — `kelviq_gross_amount: 1.16`,
  `kelviq_fees: 0.45`, `kelviq_tax: 0.00`, `kelviq_net_payout: 0.71`,
  `kelviq_currency: USD` — each with its own `updated_at`. This is where
  gross is visible, per-subscriber, without affecting the aggregate graph.
- There is **no dashboard-level toggle or separate "gross" chart** — the
  attributes are per-subscriber data, not an aggregate metric, since the
  underlying API field (`attributes`) isn't itself chartable in RevenueCat's
  UI. If an aggregate *gross* revenue view is wanted later, it would need to
  be computed outside RevenueCat (e.g. from the Supabase `subscriptions`
  table or a separate export), since RevenueCat's own charts can only read
  the one field we send as `gross`.

**Refunds**: reverse the **full gross** amount, not gross-minus-fee — Kelviq's
fee page states refunds do not return the original transaction fee, so by
the time of a refund that fee is already gone; the entire refunded gross
comes back out of payout.

## Required secrets (set in Supabase — `mdnabqsrlsxioerlqeiw`)

```
REVENUECAT_SECRET_API_KEY            # the custom billing provider's Secret API Key
REVENUECAT_API_BASE_URL              # optional; defaults to https://api.revenuecat.com
REVENUECAT_PRODUCT_ID_MONTHLY        # RevenueCat product id for the recurring monthly plan
REVENUECAT_PRODUCT_ID_YEARLY         # RevenueCat product id for the recurring yearly plan
REVENUECAT_PRODUCT_ID_ONETIME_MONTHLY # only if the UPI one-time-payment mode is in use
REVENUECAT_PRODUCT_ID_ONETIME_YEARLY  # only if the UPI one-time-payment mode is in use
```

All 5 are set. `kelviq-external-checkout` reuses the same
`REVENUECAT_PRODUCT_ID_*` vars plus the existing `KELVIQ_API_KEY` /
`KELVIQ_API_BASE_URL` / `KELVIQ_PLAN_IDENTIFIER*` secrets `kelviq-checkout`
already uses.

## Live schema corrections (found via real API responses, not just docs)

- **`external_purchase` (one-time) is NOT period-shaped like
  `external_subscription`.** A real 400 response confirmed it rejects
  `source_subscription_identifier`, `current_period_starts_at`,
  `current_period_ends_at`, `gives_access`, and `auto_renewal_status`
  ("extra fields not permitted"), and requires `source_purchase_identifier`
  instead, with `status` restricted to `"owned"` or `"refunded"`. Access
  duration for a one-time product comes from the product's own
  configuration in RevenueCat's dashboard.
- **A payment-only follow-up POST against an existing one-time purchase is
  silently ignored** — confirmed live during the backfill correction (200
  OK, `payment: null` in the response body, price unchanged). Correcting an
  existing one-time purchase's price requires resending the **full purchase
  object together with the payment** in the same request (with a strictly
  later `updated_at`), which does attach correctly.
- **No gross/tax/commission/proceeds split exists in this beta for this
  account** — confirmed by four different rejected PATCH bodies against
  `/v1/receipts/external/payments/{id}` (`tax`, `commission`,
  `tax_amount`/`commission_amount`, nested `{amount,currency}` variants, and
  `proceeds`), all "Extra inputs are not permitted". This is why Subscriber
  Attributes is used instead (see above).

## Backfill result

The 3 real Kelviq subscribers in production were backfilled (entitlement +
period) earlier, then **corrected for net payout** in this pass:

| User | Plan | Gross | Net payout now shown |
|---|---|---|---|
| `b2009de8…` | Monthly (recurring) | $1.16 | $0.71 |
| `f5720a1d…` | Monthly (one-time/UPI) | $1.16 | $0.72 |
| `00fc533d…` | Monthly (recurring) | $1.16 | $0.71 |

All 3 also have the `kelviq_gross_amount` / `kelviq_fees` / `kelviq_tax` /
`kelviq_net_payout` / `kelviq_currency` subscriber attributes set. The actual
historical gross amount charged to each user isn't stored anywhere (the
Supabase `subscriptions` table has no amount column) — $1.16 (the app's
known monthly price) was used as a stand-in for all 3, since all are on the
monthly plan. This is an assumption, not a read of real billing history.

The correction was additive — a new `payment_identifier` per user plus (for
the one-time user) a resend of the unchanged purchase object — and did not
create a duplicate purchase or touch the existing entitlement/period.

## Known gaps / things to verify before relying on this further

- **Refund event names are a guess.** `kelviq-webhook`'s `REFUND_EVENTS` set
  (`payment.refunded`, `subscription.refunded`, `order.refunded`) was not
  confirmed against a real Kelviq webhook delivery. The function logs
  clearly if a refund-shaped event doesn't carry the fields it expects.
- **Net payout is now authoritative** (see "Net payout vs. gross" above) —
  `invoice.paid` + `GET /transaction/{id}/` is the only source a RevenueCat
  payment is ever built from. The one remaining ordering edge case: if
  `invoice.paid` is somehow delivered BEFORE `subscription.created`/the
  order event for the same charge, the one-time-purchase path can't resolve
  a RevenueCat product id (no Supabase row yet to read the plan from) and
  logs + skips rather than guessing; the subscription path doesn't have
  this problem (a payment-only post needs no product id). Not expected in
  practice since Kelviq creates/charges the invoice before notifying of the
  subscription, but not proven impossible either.
- **Beta API** — RevenueCat's own docs flag both the External Purchases API
  and External Checkouts as beta; endpoint/schema details may change.

## Setup steps (already done, kept for reference)

1. RevenueCat project → **Web** → **New web provider** → **Build your own**
   → **Custom billing provider integration**, named "Kelviq".
2. Copied the configuration's **Secret API Key** into
   `REVENUECAT_SECRET_API_KEY`.
3. Created matching products in RevenueCat's catalog, noted their product
   identifiers for the `REVENUECAT_PRODUCT_ID_*` env vars.
4. Attached those products to the `minimal_clock_pro` entitlement.
