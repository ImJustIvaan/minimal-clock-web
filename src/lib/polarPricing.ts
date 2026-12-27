// Polar route pricing — the actual prices configured on the live Polar
// products (per the user's own Polar dashboard screenshots, December
// 2026), NOT a computed estimate. These are higher than the base
// (Kelviq) route intentionally, to cover Polar's processing fees.
//
// Pro Monthly: Rs199/month (India) / $4.49/month (elsewhere), 1-week free trial
// Pro Annually: Rs1,249/year (India) / $14.99/year (elsewhere), 2-week free trial
//
// *** PRODUCT-ID VERIFICATION STATUS — READ BEFORE TRUSTING THESE NUMBERS ***
// Whether POLAR_PRODUCT_ID_MONTHLY / POLAR_PRODUCT_ID_YEARLY (the env vars
// polar-checkout actually uses) point at THESE products, rather than the
// separate UPI products or the old Rs499/Rs3,599 products referenced in an
// earlier doc comment, could NOT be verified this session — the Polar MCP
// connector requires an OAuth flow this session cannot start, and there is
// no other read access to Polar's product list/API. This file documents
// the prices as given; it cannot guarantee polar-checkout's current env
// vars match them. See the final report for exactly what remains
// unverified.
export const POLAR_PRICE_INR_MONTHLY = 199;
export const POLAR_PRICE_INR_YEARLY = 1249;
export const POLAR_PRICE_USD_MONTHLY = 4.49;
export const POLAR_PRICE_USD_YEARLY = 14.99;
export const POLAR_TRIAL_MONTHLY_DAYS = 7; // 1 week
export const POLAR_TRIAL_YEARLY_DAYS = 14; // 2 weeks

// Net-after-fee estimate, for USD only — Polar's fees are charged in the
// transaction's own settlement currency, and this app has no visibility
// into whether the INR-priced product settles differently, so an INR net
// figure would be fabricated. Fee assumption unchanged from before: Polar
// Starter tier (free, the only tier assumable without dashboard/API
// confirmation; see https://polar.sh/docs/fees, fetched December 2026) —
// 5% + $0.50. This is the conservative (highest-fee) tier, so if this org
// is actually on a paid plan, real net will be slightly HIGHER than this
// estimate, never lower.
export const POLAR_FEE_PERCENT = 0.05;
export const POLAR_FEE_FIXED_USD = 0.5;
export const POLAR_FEE_TIER_CONFIRMED = false;

export function computePolarNetUsd(grossUsd: number): number {
  return Math.round((grossUsd * (1 - POLAR_FEE_PERCENT) - POLAR_FEE_FIXED_USD) * 100) / 100;
}
