// One-off backfill script: reports EXISTING Kelviq customers/subscriptions
// to RevenueCat's External Purchases API, so historical Kelviq revenue
// shows up there instead of only starting from whenever kelviq-webhook's
// RevenueCat mirror goes live.
//
// Run with Node (uses the repo's existing @supabase/supabase-js
// dependency, not Deno — this runs locally/once, not as an Edge
// Function):
//
//   node --experimental-strip-types supabase/functions/_scripts/backfill-revenuecat.ts --dry-run
//   node --experimental-strip-types supabase/functions/_scripts/backfill-revenuecat.ts
//
// Required environment variables (export these in your shell before
// running — do NOT commit them anywhere):
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY
//   REVENUECAT_SECRET_API_KEY
//   REVENUECAT_PRODUCT_ID_MONTHLY
//   REVENUECAT_PRODUCT_ID_YEARLY
//   REVENUECAT_PRODUCT_ID_ONETIME_MONTHLY   (optional, only if any manual/UPI rows exist)
//   REVENUECAT_PRODUCT_ID_ONETIME_YEARLY    (optional, only if any manual/UPI rows exist)
//   REVENUECAT_API_BASE_URL                 (optional; defaults to production)
//
// ============================================================================
// READ THIS BEFORE RUNNING — what this can and can't actually backfill
// ============================================================================
//
// 1. SOURCE DATA IS CURRENT STATE, NOT A LEDGER.
//    kelviq-webhook upserts one row per user into `subscriptions` — it does
//    NOT keep a row per historical payment/renewal. So this script can only
//    report EACH USER'S CURRENT subscription period (whatever plan/dates
//    are in that row right now) to RevenueCat — not their full renewal
//    history (e.g. "paid monthly for 8 months straight"). RevenueCat will
//    see one `INITIAL_PURCHASE`-shaped period per user, dated using
//    whatever `updated_at` is on their row today, not their true original
//    signup date. If you need RevenueCat to reflect genuine multi-period
//    history (so its cohort/retention analytics are accurate, not just
//    current entitlement), you'd need Kelviq's own transaction export
//    (CSV/dashboard) as a second, richer input — this script does not
//    attempt that; it only covers the "make existing Pro users show as Pro
//    in RevenueCat too" case, which covers entitlement correctness but not
//    historical revenue analytics.
//
// 2. REVENUECAT GENERATES NO WEBHOOKS/INTEGRATION EVENTS FOR OLD IMPORTS.
//    Per RevenueCat's own External Purchases API docs: events from
//    historical imports more than 30 days old do not fire RevenueCat
//    webhooks. So if you have anything downstream listening to RevenueCat
//    webhooks (e.g. analytics, a Slack notification on new Pro signups),
//    backfilled rows for subscriptions older than ~30 days will NOT
//    trigger those side effects — they'll just silently appear as
//    entitled customers. This is expected and not a bug in this script.
//
// 3. OVERLAPPING PERIODS ARE RECONCILED, NOT DUPLICATED — BUT CAN BE REJECTED.
//    If you run this script more than once, or a user's row changes
//    between runs, RevenueCat trims/reconciles overlapping periods for the
//    same source_subscription_identifier automatically — EXCEPT a period
//    that *completely* overlaps an existing one, which is rejected outright
//    with an error (this script logs that case and moves on; it is not
//    fatal to the run).
//
// 4. ONE-TIME (MANUAL/UPI) ROWS USE A BEST-EFFORT SCHEMA.
//    RevenueCat's docs did not publish a complete field list for the
//    one-time `external_purchase` object at the time this was written
//    (only partial notes). See _shared/revenuecat.ts's buildOneTimeReceipt
//    comment. Verify a handful of these manually in the RevenueCat
//    dashboard after running, before trusting the one-time numbers.
//
// 5. THIS NEVER WRITES TO KELVIQ OR TO THE `subscriptions` TABLE.
//    Read-only against Supabase, write-only (POST) against RevenueCat.
//    Safe to re-run; RevenueCat's own idempotency (payment_identifier
//    dedup, period reconciliation) handles repeats.
//
// ============================================================================

import { createClient } from "@supabase/supabase-js";
import {
  buildOneTimeReceipt,
  buildSubscriptionReceipt,
  postExternalReceipt,
  resolveRevenueCatProductId,
  RevenueCatApiError,
  type RevenueCatPeriod,
} from "../_shared/revenuecat.ts";

const DRY_RUN = process.argv.includes("--dry-run");
// RevenueCat doesn't document a specific rate limit for this beta endpoint;
// this is a conservative, adjustable pace so a few hundred/thousand rows
// doesn't look like abuse. Raise RC_BACKFILL_DELAY_MS if you have a lot of
// rows and want this to run faster once you've confirmed it's not getting
// rate-limited.
const DELAY_MS = Number(process.env.RC_BACKFILL_DELAY_MS ?? 250);

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing required env var: ${name}`);
    process.exit(1);
  }
  return v;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface SubscriptionRow {
  user_id: string;
  is_pro: boolean;
  gateway: string | null;
  billing_mode: "auto" | "manual" | null;
  plan: "monthly" | "yearly" | null;
  pro_until: string | null;
  kelviq_customer_id: string | null;
  kelviq_subscription_id: string | null;
  updated_at: string;
}

async function main() {
  const supabaseUrl = requireEnv("SUPABASE_URL");
  const supabaseServiceKey = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
  const revenueCatSecretKey = requireEnv("REVENUECAT_SECRET_API_KEY");

  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  console.log(DRY_RUN ? "Running in --dry-run mode: no requests will be sent to RevenueCat.\n" : "Live run: will POST to RevenueCat's External Purchases API.\n");

  const { data: rows, error } = await supabase
    .from("subscriptions")
    .select("user_id, is_pro, gateway, billing_mode, plan, pro_until, kelviq_customer_id, kelviq_subscription_id, updated_at")
    .eq("gateway", "kelviq")
    .returns<SubscriptionRow[]>();

  if (error) {
    console.error("Failed to read subscriptions table:", error);
    process.exit(1);
  }
  if (!rows || rows.length === 0) {
    console.log("No gateway='kelviq' rows found — nothing to backfill.");
    return;
  }

  console.log(`Found ${rows.length} Kelviq subscription row(s).\n`);

  // Oldest-first: RevenueCat reconciles overlapping periods for the same
  // source_subscription_identifier against what's already there, so
  // processing in a stable, chronological order avoids any ordering
  // surprises even though each user only has one row today.
  const sorted = [...rows].sort((a, b) => new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime());

  let succeeded = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of sorted) {
    const plan = row.plan ?? "monthly";
    const billingMode = row.billing_mode ?? "auto";
    const isOneTime = billingMode === "manual";

    const productId = resolveRevenueCatProductId(plan, billingMode, (name) => process.env[name]);
    if (!productId) {
      console.warn(`[skip] user ${row.user_id}: no RevenueCat product id configured for plan=${plan} billing_mode=${billingMode}`);
      skipped++;
      continue;
    }

    const sourceSubscriptionIdentifier = row.kelviq_subscription_id ?? `kelviq-onetime-${row.user_id}`;
    const periodEnd = row.pro_until ?? row.updated_at;
    // No per-period start is stored for the CURRENT period (see limitation
    // #1 above) — best approximation available is `updated_at`, i.e. "as
    // of when we last heard from Kelviq about this user." This is a known,
    // accepted imprecision for a current-state backfill.
    const periodStart = row.updated_at;

    const period: RevenueCatPeriod = {
      customerId: row.user_id,
      sourceSubscriptionIdentifier,
      sourceProductIdentifier: productId,
      currentPeriodStartsAt: periodStart,
      currentPeriodEndsAt: periodEnd,
      givesAccess: row.is_pro,
      status: row.is_pro ? "active" : "expired",
      autoRenewalStatus: isOneTime ? undefined : row.is_pro ? "will_renew" : "will_not_renew",
      updatedAt: row.updated_at,
    };

    const body = isOneTime ? buildOneTimeReceipt(period, null) : buildSubscriptionReceipt(period, null);

    if (DRY_RUN) {
      console.log(`[dry-run] would POST for user ${row.user_id}:`, JSON.stringify(body));
      succeeded++;
      continue;
    }

    try {
      await postExternalReceipt(revenueCatSecretKey, body);
      console.log(`[ok] user ${row.user_id} (${sourceSubscriptionIdentifier})`);
      succeeded++;
    } catch (err) {
      if (err instanceof RevenueCatApiError) {
        console.error(`[fail] user ${row.user_id}: RevenueCat ${err.status} — ${err.body}`);
      } else {
        console.error(`[fail] user ${row.user_id}:`, err);
      }
      failed++;
    }

    await sleep(DELAY_MS);
  }

  console.log(`\nDone. ok=${succeeded} skipped=${skipped} failed=${failed} total=${sorted.length}`);
  if (failed > 0) {
    console.log("Re-run the script to retry — RevenueCat's period reconciliation and payment_identifier dedup make this safe to repeat.");
  }
}

main();
