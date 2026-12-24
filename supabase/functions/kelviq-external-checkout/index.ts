// Supabase Edge Function: kelviq-external-checkout
//
// Implements the receiving end of RevenueCat's "External Checkouts" beta
// (part of the same "Build your own" custom billing provider integration
// as kelviq-webhook's RevenueCat mirror). When someone picks a Minimal
// product from a RevenueCat-powered paywall (Web SDK, Web Purchase Link,
// or a Funnel) configured to use this provider, RevenueCat's web
// front end redirects the browser here with query params identifying the
// buyer and the product — THIS function is responsible for sending them
// on to Kelviq's own hosted checkout, and later, once Kelviq confirms
// payment (via kelviq-webhook), reporting the purchase back to
// RevenueCat tagged with the checkout_token below so RevenueCat can
// resolve that specific checkout attempt.
//
// Docs used: https://docs.kelviq.com/api-reference/checkout/create-a-checkout-session
//            https://www.revenuecat.com/docs/web/external-stores/external-checkouts/overview
//
// Deploy with verify_jwt = false — RevenueCat's redirect is an
// unauthenticated browser GET; there is no Supabase session at this
// point (the person may not even be signed in to Minimal yet — Kelviq
// itself collects their email at checkout).
//
// IMPORTANT, read before enabling in RevenueCat: the app_user_id
// RevenueCat sends here is whatever its SDK was configured with on the
// client that started checkout — for Minimal, that must be the Supabase
// user id (same id Kelviq's own checkout flow uses as `customerId`,
// same id kelviq-webhook maps back via metadata.user_id). If the
// RevenueCat-side SDK on a given client was configured with some other
// identifier, the two systems will create duplicate/unlinked customer
// records. Confirm this before flipping this on for real traffic.
//
// Required secrets (same ones kelviq-checkout already uses):
//   KELVIQ_API_KEY      - a Server API key from the Kelviq dashboard
//   KELVIQ_API_BASE_URL - optional; defaults to the production API.
//                         Set to https://sandboxapi.kelviq.com for testing.
//   REVENUECAT_PRODUCT_ID_MONTHLY / _YEARLY / _ONETIME_MONTHLY / _ONETIME_YEARLY
//                       - same mapping kelviq-webhook uses, in reverse:
//                         this function needs to turn RevenueCat's
//                         product_id BACK into a Kelviq plan. If you add
//                         more products, extend revenueCatProductIdToPlan().

import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const KELVIQ_API_BASE_URL = Deno.env.get("KELVIQ_API_BASE_URL") ?? "https://api.kelviq.com";

function revenueCatProductIdToPlan(productId: string): { plan: "monthly" | "yearly" } | null {
  if (productId === Deno.env.get("REVENUECAT_PRODUCT_ID_MONTHLY")) return { plan: "monthly" };
  if (productId === Deno.env.get("REVENUECAT_PRODUCT_ID_YEARLY")) return { plan: "yearly" };
  if (productId === Deno.env.get("REVENUECAT_PRODUCT_ID_ONETIME_MONTHLY")) return { plan: "monthly" };
  if (productId === Deno.env.get("REVENUECAT_PRODUCT_ID_ONETIME_YEARLY")) return { plan: "yearly" };
  return null;
}

function isOneTimeProductId(productId: string): boolean {
  return (
    productId === Deno.env.get("REVENUECAT_PRODUCT_ID_ONETIME_MONTHLY") ||
    productId === Deno.env.get("REVENUECAT_PRODUCT_ID_ONETIME_YEARLY")
  );
}

Deno.serve(async (req) => {
  if (req.method !== "GET") {
    return new Response("Method not allowed", { status: 405 });
  }

  const url = new URL(req.url);
  const appUserId = url.searchParams.get("app_user_id");
  const productId = url.searchParams.get("product_id");
  const checkoutToken = url.searchParams.get("checkout_token");
  const returnUrl = url.searchParams.get("return_url");

  if (!appUserId || !productId || !checkoutToken) {
    return new Response("Missing required RevenueCat checkout parameters (app_user_id, product_id, checkout_token)", { status: 400 });
  }

  const mapped = revenueCatProductIdToPlan(productId);
  if (!mapped) {
    console.error(`kelviq-external-checkout: unknown RevenueCat product_id ${productId} — add it to revenueCatProductIdToPlan()`);
    return new Response("Unknown product", { status: 400 });
  }

  const chargePeriod = isOneTimeProductId(productId) ? "ONE_TIME" : mapped.plan === "yearly" ? "YEARLY" : "MONTHLY";
  const planIdentifier = isOneTimeProductId(productId)
    ? Deno.env.get(mapped.plan === "yearly" ? "KELVIQ_PLAN_IDENTIFIER_UPI_YEARLY" : "KELVIQ_PLAN_IDENTIFIER_UPI_MONTHLY")
    : Deno.env.get("KELVIQ_PLAN_IDENTIFIER");
  if (!planIdentifier) {
    console.error(`kelviq-external-checkout: Kelviq plan identifier not configured for product_id=${productId}`);
    return new Response("Checkout is not configured yet", { status: 500 });
  }

  // On return from Kelviq, send the browser back through RevenueCat's own
  // return_url with the outcome appended, exactly as the External
  // Checkouts docs specify — RevenueCat's own return_url already carries
  // checkout_token, we only add checkout_outcome.
  const successReturn = returnUrl ? `${returnUrl}${returnUrl.includes("?") ? "&" : "?"}checkout_outcome=success` : undefined;
  const cancelReturn = returnUrl ? `${returnUrl}${returnUrl.includes("?") ? "&" : "?"}checkout_outcome=cancelled` : undefined;

  let kelviqRes: Response;
  try {
    kelviqRes = await fetch(`${KELVIQ_API_BASE_URL}/api/v1/checkout/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${Deno.env.get("KELVIQ_API_KEY")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        planIdentifier,
        chargePeriod,
        customerId: appUserId,
        ...(successReturn ? { successUrl: successReturn } : {}),
        ...(cancelReturn ? { cancelUrl: cancelReturn } : {}),
        metadata: {
          user_id: appUserId,
          billing_mode: isOneTimeProductId(productId) ? "manual" : "auto",
          plan: mapped.plan,
          // Carried through to Kelviq's webhook payload so kelviq-webhook
          // can include it on the RevenueCat receipt as
          // purchase.metadata.rc_checkout_token, per RevenueCat's External
          // Checkouts docs — NOTE: this requires the
          // REVENUECAT_METADATA_ENABLED opt-in contacted-RevenueCat-for
          // feature mentioned in their docs; without it, RevenueCat still
          // resolves the checkout via app_user_id + product_id + timing,
          // just less precisely. See docs/revenuecat-kelviq-integration.md.
          rc_checkout_token: checkoutToken,
        },
      }),
    });
  } catch (err) {
    console.error("kelviq-external-checkout: fetch to Kelviq API threw", err);
    return new Response("Could not reach the payment provider", { status: 502 });
  }

  if (!kelviqRes.ok) {
    const text = await kelviqRes.text();
    console.error("kelviq-external-checkout: Kelviq API error", kelviqRes.status, text);
    return new Response("Could not start checkout", { status: 502 });
  }

  const checkout = await kelviqRes.json();
  if (!checkout.checkoutUrl) {
    console.error("kelviq-external-checkout: Kelviq response missing checkoutUrl", JSON.stringify(checkout));
    return new Response("Could not start checkout", { status: 502 });
  }

  return new Response(null, { status: 302, headers: { Location: checkout.checkoutUrl } });
});
