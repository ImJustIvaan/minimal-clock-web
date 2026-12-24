# Kelviq → RevenueCat integration (custom billing provider, beta)

Mirrors Kelviq subscription/payment events into RevenueCat via RevenueCat's
own **External Purchases API** — the same mechanism RevenueCat's partner
integrations (e.g. Dodo Payments) use, except here *we* maintain the
integration ("Build your own" rather than "Built by partners"). This makes
Kelviq (web) purchases visible as active entitlements to anything using
RevenueCat's SDK — e.g. a mobile app checking `Purchases.shared.getCustomerInfo()`.

**Status: code + tests only. Nothing here has been deployed. No Edge
Function has been redeployed, no secrets have been set, no backfill has
been run against production.** See "Deployment — not yet done" at the
bottom before any of this goes live.

## What was built

| File | Purpose |
|---|---|
| `supabase/functions/_shared/revenuecat.ts` | Pure payload builders for RevenueCat's `/v1/receipts/external` endpoint — subscription purchases, one-time purchases, refunds — plus the Kelviq-plan → RevenueCat-product-id lookup. No network code beyond a single `postExternalReceipt()` fetch wrapper. |
| `supabase/functions/_shared/__tests__/revenuecat.test.ts` | Unit tests for the above (9 tests, all passing — run with `node --experimental-strip-types --test supabase/functions/_shared/__tests__/revenuecat.test.ts`). |
| `supabase/functions/kelviq-webhook/index.ts` | Updated version of the existing, already-deployed `kelviq-webhook` function. Behavior for the Supabase `subscriptions` table is **unchanged** — it additionally mirrors every event (subscription created/updated/cancelled, one-time purchase, refund) to RevenueCat, best-effort (a RevenueCat failure is logged, never allowed to fail the webhook response or affect the Supabase write). |
| `supabase/functions/kelviq-external-checkout/index.ts` | New function implementing RevenueCat's **External Checkouts** beta — the redirect target RevenueCat sends a browser to when someone buys through a RevenueCat-powered paywall. It starts a Kelviq checkout session and redirects there, then round-trips back to RevenueCat's `return_url`. |
| `supabase/functions/_scripts/backfill-revenuecat.ts` | One-off Node script to report **existing** Kelviq customers to RevenueCat (see "Backfilling existing data" below). |

## How the event mapping works

RevenueCat's beta has **one endpoint for every lifecycle event** —
`POST /v1/receipts/external` — and infers which event fires (INITIAL_PURCHASE,
RENEWAL, CANCELLATION, EXPIRATION, BILLING_ISSUE, SUBSCRIPTION_EXTENDED) from
the fields in the body, not from a `type` you set. `kelviq-webhook` builds
the right shape per Kelviq event:

- `subscription.created` / `subscription.updated` → a period with
  `status: "active"` (or `"expired"` if Kelviq's own status is `"canceled"`),
  `auto_renewal_status` reflecting whether it'll renew, and — only on
  `subscription.created` — a payment object.
- `subscription.cancelled` → a period with `status: "expired"`,
  `gives_access: false`, `auto_renewal_status: "will_not_renew"`.
- One-time (UPI) purchase (`metadata.billing_mode === "manual"`) → an
  `external_purchase` with a fixed-duration period (30/365 days), same as
  how `kelviq-webhook` already computes `pro_until` for Supabase.
- Refund events → **not** confirmed against Kelviq's real event names (see
  "Known gaps" below) — reports a negative-`gross` payment against the
  original `source_subscription_identifier`, per RevenueCat's docs.

## Required secrets (names only — set no values until you deploy)

```
REVENUECAT_SECRET_API_KEY            # the custom billing provider's Secret API Key (see setup below)
REVENUECAT_API_BASE_URL              # optional; defaults to https://api.revenuecat.com
REVENUECAT_PRODUCT_ID_MONTHLY        # RevenueCat product id for the recurring monthly plan
REVENUECAT_PRODUCT_ID_YEARLY         # RevenueCat product id for the recurring yearly plan
REVENUECAT_PRODUCT_ID_ONETIME_MONTHLY # only if the UPI one-time-payment mode is in use
REVENUECAT_PRODUCT_ID_ONETIME_YEARLY  # only if the UPI one-time-payment mode is in use
```

`kelviq-external-checkout` reuses the same four `REVENUECAT_PRODUCT_ID_*`
vars (to map a RevenueCat product id back to a Kelviq plan) plus the
existing `KELVIQ_API_KEY` / `KELVIQ_API_BASE_URL` / `KELVIQ_PLAN_IDENTIFIER*`
secrets `kelviq-checkout` already uses.

## Setup steps (you do these in the RevenueCat dashboard — not done yet)

1. In your RevenueCat project, open **Web** → **New web provider**.
2. Under **Build your own**, choose **Custom billing provider integration**
   (not "Built by partners" — that list is for pre-built integrations like
   Dodo Payments; this is the self-built path).
3. Give it a configuration name (e.g. "Kelviq") and save.
4. Open the saved configuration under **Web** — it shows:
   - **Public API Key** (not needed for this integration — that's for
     client-side RevenueCat SDK calls, not ours)
   - **Secret API Key** — copy this into `REVENUECAT_SECRET_API_KEY`
   - **REST API Identifier** — RevenueCat's internal id for this provider;
     keep a note of it, not needed as an env var here
5. In RevenueCat's product catalog, create (or confirm) products matching
   your Kelviq plans, and note their RevenueCat product identifiers for
   the `REVENUECAT_PRODUCT_ID_*` env vars above.
6. Attach those products to the entitlement your apps check (e.g. `pro`).
7. If you want RevenueCat-powered paywalls (Web SDK / Web Purchase Links /
   Funnels) to actually redirect through Kelviq checkout, configure this
   provider's **External Checkouts** redirect URL to point at your deployed
   `kelviq-external-checkout` function's URL — this step only matters if
   you want RevenueCat-initiated checkout, not just mirroring Kelviq's
   existing checkout flow (which already works today via `kelviq-checkout`).

## Backfilling existing data

`supabase/functions/_scripts/backfill-revenuecat.ts` reports your **current**
Kelviq subscribers to RevenueCat so people who are already Pro via Kelviq
don't look un-entitled there. Run with:

```bash
# Preview what would be sent, without calling RevenueCat:
node --experimental-strip-types supabase/functions/_scripts/backfill-revenuecat.ts --dry-run

# Actually send it:
node --experimental-strip-types supabase/functions/_scripts/backfill-revenuecat.ts
```

Needs `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `REVENUECAT_SECRET_API_KEY`,
and the `REVENUECAT_PRODUCT_ID_*` vars above set in your shell environment
first (not committed anywhere).

### What this backfill can and can't do — read before running

1. **It can only report current state, not full history.** The Supabase
   `subscriptions` table is a **current-state** table — `kelviq-webhook`
   `upsert`s one row per user, it doesn't log every past renewal. So each
   user backfills as a single period dated from their row's `updated_at`
   (i.e. "whenever we last heard from Kelviq about them"), not their true
   original signup date, and not a full renewal-by-renewal history.
   RevenueCat will show each existing Pro user as entitled *today* — it
   will **not** show their actual multi-month/year payment history, cohort
   data, or true original purchase date. If accurate historical revenue
   analytics in RevenueCat matter (not just "who is currently entitled"),
   that would need a separate pass reading Kelviq's own transaction export,
   which this script does not attempt.
2. **RevenueCat fires no webhooks/integration events for anything backfilled
   from more than 30 days ago.** Per RevenueCat's own docs for this beta:
   historical imports older than 30 days generate no downstream webhook
   events. So if anything listens to RevenueCat webhooks (analytics, Slack
   notifications, etc.), backfilled older subscribers will show up silently
   in RevenueCat's dashboard/API but will **not** trigger any of that — this
   is expected, not a bug.
3. **Overlapping periods are reconciled on re-run, except full overlaps,
   which are rejected.** Safe to re-run the whole script; a period that
   completely duplicates one already on file gets rejected by RevenueCat
   with an error, which the script logs and continues past (not fatal).
4. **One-time (UPI) purchases use a best-effort schema** — RevenueCat's
   beta docs didn't publish a complete field list for the one-time
   `external_purchase` object at the time this was written. Spot-check a
   few of these in the RevenueCat dashboard after running before trusting
   the numbers.
5. **Never touches Kelviq or the Supabase `subscriptions` table** — read
   Supabase, write RevenueCat, nothing else.

## Known gaps / things to verify before relying on this

- **Refund event names are a guess.** `kelviq-webhook`'s `REFUND_EVENTS` set
  (`payment.refunded`, `subscription.refunded`, `order.refunded`) was not
  confirmed against a real Kelviq webhook delivery — Kelviq's docs on exact
  refund event naming weren't fully available when this was written. The
  function logs clearly if a refund-shaped event doesn't carry the fields
  it expects; trigger a real test refund in Kelviq's dashboard and check
  the logs before trusting this path.
- **Field names read off `obj`** (e.g. `obj.current_period_start`,
  `obj.latest_charge_id`, `obj.amount`) are best-guess based on Kelviq's
  existing webhook payload shape already used elsewhere in this codebase —
  the original `kelviq-webhook` had the same caveat documented in its own
  header comment ("double-check the field names under `data.object` against
  what Kelviq actually sent"). That caveat applies doubly here since more
  fields are now read from the same payload.
- **One-time `external_purchase` schema** is incomplete in RevenueCat's
  published docs (see backfill point 4 above) — applies to the live webhook
  path too, not just the backfill.
- **`rc_checkout_token` metadata** on External Checkouts requires an opt-in
  RevenueCat feature ("contact RevenueCat to enable custom metadata") not
  confirmed as enabled for this account — without it, RevenueCat still
  resolves a checkout via `app_user_id` + `product_id` + timing, just less
  precisely tied to that specific checkout attempt.
- **Beta API** — RevenueCat's own docs flag both the External Purchases API
  and External Checkouts as beta; endpoint/schema details may change.

## Deployment — not yet done

Nothing above has been deployed or run against production. To actually turn
this on:

1. Review this doc and the four files above.
2. Set the `REVENUECAT_*` secrets (names listed above) on the Supabase
   project via `create_edge_function_secret` or the dashboard.
3. Redeploy `kelviq-webhook` (replaces the currently-live version — verify
   the diff against what's live first, since this file is the full
   replacement, not a patch).
4. Deploy `kelviq-external-checkout` as a new function (only needed if you
   want RevenueCat-initiated checkout via External Checkouts — skip this if
   you only want the one-way mirror from Kelviq's existing checkout flow).
5. Trigger one real test event from Kelviq's dashboard (a test subscription
   and, separately, a test refund) and confirm in RevenueCat's dashboard
   that the customer/entitlement appears as expected before trusting this
   for real traffic.
6. Only then run the backfill script (dry-run first) against production.

None of steps 2–6 have been done. Say the word and I'll do them in order,
or do them yourself per the steps above.
