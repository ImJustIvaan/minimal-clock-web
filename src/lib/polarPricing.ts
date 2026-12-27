// Computes a "Polar route" price that should net approximately the same
// amount as the existing (Kelviq) route, given Polar's higher processing
// fees — shown to the user BEFORE they click through to Polar checkout, per
// the requirement that nothing increases as a surprise at checkout.
//
// *** KNOWN LIMITATION — READ BEFORE CHANGING THESE NUMBERS ***
// Polar's transaction fee depends on which BILLING PLAN this specific
// Polar organization is on (confirmed from https://polar.sh/docs/fees,
// fetched December 2026):
//   Starter (free):  5%   + $0.50
//   Pro ($20/mo):    3.8% + $0.40
//   Growth ($100/mo): 3.6% + $0.35
//   Scale ($400/mo): 3.4% + $0.30
//   Early Member (orgs created before 2026-05-27, if still on it): 4% + $0.40 (+0.5% subscription fee)
// There is no API/MCP access available to this session to confirm which
// plan this organization is actually on (the Polar MCP connector requires
// an OAuth flow this session cannot start), so the constant below uses the
// FREE "Starter" tier — the only one that can be assumed without
// confirmation, and the most conservative (highest) one, so this estimate
// never UNDERSTATES what Polar actually takes. If this organization is on
// a paid plan, the real fee is lower and this number is a safe overestimate
// (net received would be slightly higher than assumed) — verify in the
// Polar dashboard (Settings -> Billing) and adjust POLAR_FEE_PERCENT /
// POLAR_FEE_FIXED_USD below if so.
//
// +1.5% is added for cards issued outside the US (confirmed, same page) —
// NOT applied here because the Polar route is only offered to non-India
// visitors paying in USD via a US-available method (see PricingPage), and
// Cash App Pay / Amazon Pay explicitly do NOT incur this surcharge per the
// same page ("other payment methods" are exempt) — only non-US-issued
// CARDS do. A card payment from a non-US-issued card would still incur it;
// not modeled here since we can't know the card's issuing country before
// checkout, so the displayed price is the non-surcharged baseline — a
// genuinely international card may see a slightly higher charge at Polar's
// own checkout, same as it would show a higher total charge on the
// existing Kelviq route in any currency-conversion scenario.
export const POLAR_FEE_PERCENT = 0.05; // Starter tier, see note above
export const POLAR_FEE_FIXED_USD = 0.5; // Starter tier, see note above
export const POLAR_FEE_TIER_CONFIRMED = false; // flips to true once the real plan is verified

/** Given a target NET amount (what we want to actually receive after
 * Polar's fee), returns the GROSS price to charge so that
 * gross * (1 - fee%) - fixedFee ≈ net, then rounds to a clean price point
 * (x.99 for amounts under $20, whole dollars above — matches this app's
 * existing $2.99/$12.99 price-point style). */
export function computePolarGrossPrice(targetNetUsd: number): number {
  const rawGross = (targetNetUsd + POLAR_FEE_FIXED_USD) / (1 - POLAR_FEE_PERCENT);
  return roundToCleanPricePoint(rawGross);
}

function roundToCleanPricePoint(amount: number): number {
  if (amount < 20) {
    // Round UP to the next .99 price point, never below the raw amount, so
    // net received is never short of target.
    const whole = Math.floor(amount);
    const candidate = whole + 0.99;
    return candidate >= amount ? candidate : whole + 1.99;
  }
  return Math.ceil(amount);
}

export function computePolarNetUsd(grossUsd: number): number {
  return Math.round((grossUsd * (1 - POLAR_FEE_PERCENT) - POLAR_FEE_FIXED_USD) * 100) / 100;
}
