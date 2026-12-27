// Geo + currency helpers for PricingPage.
//
// India gets its own fixed INR pricing and UPI/mandate flow (handled
// separately in PricingPage). Everywhere else, we show the US-dollar price
// converted into the visitor's local currency for *display only* — Kelviq
// itself resolves the actual charge currency/amount server-side from the
// customer's IP (see kelviq-checkout's clientIp param and its own
// localized pricing config), so this conversion is clearly labeled
// "approximate" in the UI rather than presented as the exact charge amount.

export interface GeoInfo {
  countryCode: string; // ISO 3166-1 alpha-2, e.g. "IN", "US", "DE"
  currency: string; // ISO 4217, e.g. "INR", "USD", "EUR" — may be absent -> "USD"
}

const GEO_TIMEOUT_MS = 2500;
const RATE_TIMEOUT_MS = 2500;

/** Best-effort IP geolocation. Falls back to India on any failure/timeout
 * so the page never shows a broken state — India is this app's primary
 * market and its pricing section is fully functional without this call. */
export async function detectGeo(): Promise<GeoInfo> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GEO_TIMEOUT_MS);
  try {
    const res = await fetch('https://ipapi.co/json/', { signal: controller.signal });
    const data = await res.json();
    const countryCode: string = data?.country_code ?? 'IN';
    const currency: string = data?.currency ?? (countryCode === 'IN' ? 'INR' : 'USD');
    return { countryCode, currency };
  } catch {
    return { countryCode: 'IN', currency: 'INR' };
  } finally {
    clearTimeout(timeout);
  }
}

/** Fetches a USD -> target exchange rate from a free, keyless API. Returns
 * null on any failure (network, unsupported currency, timeout) so callers
 * can fall back to showing the plain USD price rather than a wrong number. */
export async function fetchUsdExchangeRate(targetCurrency: string): Promise<number | null> {
  if (targetCurrency.toUpperCase() === 'USD') return 1;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RATE_TIMEOUT_MS);
  try {
    const res = await fetch('https://api.exchangerate-api.com/v4/latest/USD', { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    const rate = data?.rates?.[targetCurrency.toUpperCase()];
    return typeof rate === 'number' && rate > 0 ? rate : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/** Rounds a converted price to a sensible number of decimals for display:
 * 0 decimals for currencies that don't normally show cents/paise-scale
 * amounts at these price points (e.g. JPY), 2 otherwise. */
export function roundForDisplay(amount: number, currency: string): number {
  const zeroDecimalCurrencies = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'HUF']);
  if (zeroDecimalCurrencies.has(currency.toUpperCase())) return Math.round(amount);
  return Math.round(amount * 100) / 100;
}

/** Formats a converted amount using the currency's own typical symbol via
 * Intl, falling back to "<CODE> <amount>" if the currency code isn't
 * recognized by the runtime's Intl data. */
/** India gets its own fixed INR pricing + UPI/mandate flow; every other
 * country shows the converted US price with no UPI mandate screen. Kept as
 * a tiny pure function so the gating logic itself is directly testable
 * without rendering the page. */
export function isIndia(countryCode: string): boolean {
  return countryCode.toUpperCase() === 'IN';
}

export function formatCurrency(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency.toUpperCase(),
      currencyDisplay: 'narrowSymbol',
      maximumFractionDigits: roundForDisplay(amount, currency) % 1 === 0 ? 0 : 2,
    }).format(amount);
  } catch {
    return `${currency.toUpperCase()} ${amount.toFixed(2)}`;
  }
}
