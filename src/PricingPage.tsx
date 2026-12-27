import { useState, useEffect } from 'react';
import { Check, Clock, AlertTriangle } from 'lucide-react';
import confetti from 'canvas-confetti';
import { supabase } from './lib/supabaseClient';
import { useAuth } from './lib/useAuth';
import AuthModal from './components/AuthModal';
import { CardIcon, UpiIcon, CashAppPayIcon, AmazonPayIcon, PaymentBadge } from './components/PaymentIcons';
import { detectGeo, fetchUsdExchangeRate, formatCurrency, isIndia, roundForDisplay, type GeoInfo } from './lib/currency';
import {
  POLAR_PRICE_INR_MONTHLY,
  POLAR_PRICE_INR_YEARLY,
  POLAR_PRICE_USD_MONTHLY,
  POLAR_PRICE_USD_YEARLY,
  POLAR_TRIAL_MONTHLY_DAYS,
  POLAR_TRIAL_YEARLY_DAYS,
} from './lib/polarPricing';

function triggerWelcomeConfetti() {
  const duration = 3000;
  const animationEnd = Date.now() + duration;
  const defaults = { startVelocity: 30, spread: 360, ticks: 60, zIndex: 100 };
  const randomInRange = (min: number, max: number) => Math.random() * (max - min) + min;
  const interval: ReturnType<typeof setInterval> = setInterval(() => {
    const timeLeft = animationEnd - Date.now();
    if (timeLeft <= 0) return clearInterval(interval);
    const particleCount = 50 * (timeLeft / duration);
    confetti(Object.assign({}, defaults, { particleCount, origin: { x: randomInRange(0.1, 0.3), y: Math.random() - 0.2 } }));
    confetti(Object.assign({}, defaults, { particleCount, origin: { x: randomInRange(0.7, 0.9), y: Math.random() - 0.2 } }));
  }, 250);
}

const SUPPORT_EMAIL = 'minimalclock@ivaan.cc';

// Payment gateway in use for checkout right now. Polar's integration
// (polar-checkout Edge Function) stays deployed and working — it's just
// not the one offered to the public at the moment. Switch this back to
// 'polar' to re-enable it without touching anything else.
const ACTIVE_GATEWAY: 'polar' | 'kelviq' = 'kelviq';
const CHECKOUT_FUNCTION = ACTIVE_GATEWAY === 'kelviq' ? 'kelviq-checkout' : 'polar-checkout';

const PRO_FEATURES = [
  'Custom themes for the clock, timer, and stopwatch',
  'Custom message and sound for the hourly notifier',
  'Custom countdown themes, including a custom ending sound',
  'Custom countdown animations',
  'Custom countdown photos/backgrounds',
];

// Displayed price only — the actual charge is resolved by Kelviq itself from
// the customer's IP (passed through by the kelviq-checkout function) against
// the localized USD price configured on the plan in the Kelviq dashboard.
// This client-side region guess just picks which of these two to *show*;
// if it ever disagrees with Kelviq's own resolution (e.g. a VPN), the
// checkout page itself is still the source of truth for what's charged.
const PRICING = {
  IN: { currency: '₹', monthly: 99, yearly: 999 },
  US: { currency: '$', monthly: 2.99, yearly: 12.99 },
} as const;

// UPI AutoPay (recurring mandate) e-mandates without Additional Factor of
// Authentication are capped at this amount by NPCI's own rules — this is a
// ceiling on what a bank/UPI app will ever LET a merchant collect per
// mandate, not a price. We could not verify Kelviq's own hosted checkout
// configuration for this account (no Kelviq dashboard/API access to the
// checkout-page config in this session), so this is the generic NPCI
// AutoPay ceiling, not a Kelviq-specific confirmed figure — flagged in the
// warning copy itself ("your UPI app" sets this, not us) so it stays
// accurate even if Kelviq's actual mandate request differs.
const UPI_MANDATE_MAX_INR = 15000;

// Resumed Polar integration (Card, and — for US customers — Cash App Pay /
// Amazon Pay). Prices/trials below are the actual values configured on the
// live Polar products per the user's own Polar dashboard (December 2026):
// Pro Monthly = Rs199/USD4.49 with a 1-week trial; Pro Annually =
// Rs1,249/USD14.99 with a 2-week trial. Offered only outside India in the
// USD form (India keeps its own Rs199/Rs1,249 Polar price, shown alongside
// the base Kelviq route, not instead of it): Cash App Pay/Amazon Pay are
// USD-only, US-based (confirmed against Polar's own docs, December 2026).
//
// *** PRODUCT-ID VERIFICATION — READ BEFORE TRUSTING THIS ENABLES CORRECTLY ***
// Enabling this route sends the customer to whatever Polar checkout
// POLAR_PRODUCT_ID_MONTHLY/YEARLY (env vars read by the polar-checkout
// function) currently point at. This session could not verify those env
// vars actually point at the Pro Monthly/Pro Annually products described
// above (vs. the separate UPI products, or the old Rs499/Rs3,599 products
// an earlier doc comment referenced) — there is no Polar dashboard/API
// access available (the Polar MCP connector needs an OAuth flow this
// session can't start), and Supabase secret VALUES are never readable, only
// settable. The user has explicitly authorised enabling this route despite
// that; see the final report for exactly what remains unverified.
const POLAR_ROUTE_ENABLED = true;

export default function PricingPage() {
  const [isDarkMode] = useState(() => {
    try {
      const saved = localStorage.getItem('isDarkMode');
      if (saved !== null) return JSON.parse(saved);
    } catch {}
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const [billing, setBilling] = useState<'monthly' | 'yearly'>(() => {
    const param = new URLSearchParams(window.location.search).get('billing');
    return param === 'yearly' ? 'yearly' : 'monthly';
  });
  const [method, setMethod] = useState<'card' | 'upi'>('card');
  const [showMethodModal, setShowMethodModal] = useState(false);
  const [showMandateWarning, setShowMandateWarning] = useState(false);
  const [polarLoading, setPolarLoading] = useState(false);
  const { user } = useAuth();
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [checkoutLoading, setCheckoutLoading] = useState<'monthly' | 'yearly' | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [geo, setGeo] = useState<GeoInfo>({ countryCode: 'IN', currency: 'INR' });
  const [usdRate, setUsdRate] = useState<number | null>(null);
  const [subscription, setSubscription] = useState<{ is_pro: boolean; plan: string | null; pro_until: string | null; gateway: string | null; billing_mode: string | null } | null>(null);
  const [subscriptionLoaded, setSubscriptionLoaded] = useState(false);
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);
  const [showWelcomeToPro, setShowWelcomeToPro] = useState(false);
  const [checkoutSuccess] = useState(() => new URLSearchParams(window.location.search).get('checkout') === 'success');

  useEffect(() => {
    if (!user) { setSubscription(null); setSubscriptionLoaded(true); return; }
    let cancelled = false;
    setSubscriptionLoaded(false);
    supabase
      .from('subscriptions')
      .select('is_pro, plan, pro_until, gateway, billing_mode')
      .eq('user_id', user.id)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled) return;
        setSubscription(data ?? null);
        setSubscriptionLoaded(true);
      });
    return () => { cancelled = true; };
  }, [user]);

  // After a successful checkout redirect, the webhook that marks is_pro
  // true may not have landed yet — poll briefly instead of relying on the
  // single fetch above, then celebrate once it confirms Pro is active.
  useEffect(() => {
    if (!checkoutSuccess || !user) return;
    let cancelled = false;
    let attempts = 0;
    const poll = async () => {
      const { data } = await supabase
        .from('subscriptions')
        .select('is_pro, plan, pro_until, gateway, billing_mode')
        .eq('user_id', user.id)
        .maybeSingle();
      if (cancelled) return;
      const expired = !!data?.pro_until && new Date(data.pro_until) <= new Date();
      const active = !!data?.is_pro && !expired;
      if (active) {
        setSubscription(data);
        setSubscriptionLoaded(true);
        setShowWelcomeToPro(true);
        triggerWelcomeConfetti();
        const url = new URL(window.location.href);
        url.searchParams.delete('checkout');
        window.history.replaceState({}, '', url.toString());
        return;
      }
      attempts += 1;
      if (attempts < 10) setTimeout(poll, 2000);
    };
    poll();
    return () => { cancelled = true; };
  }, [checkoutSuccess, user]);

  const isManualBilling = subscription?.billing_mode === 'manual';
  const isExpired = !!subscription?.pro_until && new Date(subscription.pro_until) <= new Date();
  const isActiveSubscriber = !!subscription?.is_pro && !isExpired;

  const openBillingPortal = async () => {
    setPortalError(null);
    setPortalLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke('kelviq-portal', {});
      if (error || !data?.url) throw error || new Error('No portal URL returned');
      window.location.href = data.url;
    } catch {
      setPortalError("Couldn't open the billing portal. Please try again, or email us.");
      setPortalLoading(false);
    }
  };

  // Best-effort client-side region guess, just for which price/flow to
  // display — the checkout itself (Kelviq, resolving from the customer's
  // IP server-side) remains the source of truth for what's actually
  // charged. Falls back to showing India pricing silently on any
  // failure/timeout, same as before.
  useEffect(() => {
    let cancelled = false;
    detectGeo().then((g) => { if (!cancelled) setGeo(g); });
    return () => { cancelled = true; };
  }, []);

  const inIndia = isIndia(geo.countryCode);

  // Non-India: fetch a USD -> local-currency rate for a DISPLAY-ONLY
  // conversion of the US price. Never affects India, and never affects
  // what's actually charged — see the disclaimer rendered near the price.
  useEffect(() => {
    if (inIndia || geo.currency.toUpperCase() === 'USD') { setUsdRate(geo.currency.toUpperCase() === 'USD' ? 1 : null); return; }
    let cancelled = false;
    fetchUsdExchangeRate(geo.currency).then((rate) => { if (!cancelled) setUsdRate(rate); });
    return () => { cancelled = true; };
  }, [inIndia, geo.currency]);

  const prices = inIndia ? PRICING.IN : PRICING.US;
  const monthlyEquivalent = prices.yearly / 12;
  const savingsPct = Math.round((1 - monthlyEquivalent / prices.monthly) * 100);

  // For non-India, convert the US price into the visitor's local currency
  // for display, clearly labeled as approximate/converted (the actual
  // charge currency/amount is resolved by Kelviq itself, same as before).
  const showConvertedPrice = !inIndia && geo.currency.toUpperCase() !== 'USD' && usdRate != null;
  function convertedPriceLabel(usdAmount: number): string | null {
    if (!showConvertedPrice || usdRate == null) return null;
    return formatCurrency(roundForDisplay(usdAmount * usdRate, geo.currency), geo.currency);
  }

  // Polar route's own price/trial for the current region + plan.
  const polarPrice = inIndia
    ? (billing === 'monthly' ? POLAR_PRICE_INR_MONTHLY : POLAR_PRICE_INR_YEARLY)
    : (billing === 'monthly' ? POLAR_PRICE_USD_MONTHLY : POLAR_PRICE_USD_YEARLY);
  const polarCurrencySymbol = inIndia ? '₹' : '$';
  const polarConverted = !inIndia ? convertedPriceLabel(polarPrice) : null;
  const polarTrialDays = billing === 'monthly' ? POLAR_TRIAL_MONTHLY_DAYS : POLAR_TRIAL_YEARLY_DAYS;
  const polarTrialLabel = polarTrialDays === 7 ? '1-week' : polarTrialDays === 14 ? '2-week' : `${polarTrialDays}-day`;

  // `planOverride`/`methodOverride` let the manual-billing renew buttons
  // start a specific plan's checkout directly, regardless of the toggles
  // above (those only drive the main signup card).
  const startCheckout = async (planOverride?: 'monthly' | 'yearly', methodOverride?: 'card' | 'upi') => {
    setCheckoutError(null);
    if (!user) {
      setShowAuthModal(true);
      return;
    }
    const plan = planOverride ?? billing;
    const checkoutMethod = methodOverride ?? method;
    if (isActiveSubscriber && !isManualBilling && !planOverride) return; // use the billing portal instead
    setCheckoutLoading(plan);
    try {
      const { data, error } = await supabase.functions.invoke(CHECKOUT_FUNCTION, {
        body: { plan, method: checkoutMethod },
      });
      if (error || !data?.url) throw error || new Error('No checkout URL returned');
      window.location.href = data.url;
    } catch {
      setCheckoutError("Couldn't start checkout. Please try again in a moment, or email us.");
      setCheckoutLoading(null);
    }
  };

  // Resumed Polar route (Card / Cash App Pay / Amazon Pay, non-India only).
  // Reuses the polar-checkout Edge Function exactly as already deployed —
  // see src/lib/polarPricing.ts for why the price shown here may not
  // exactly match what the existing Polar product is configured to charge
  // (that product's own price was not changed by this session; see the
  // final report for the reconciliation this needs before go-live).
  const startPolarCheckout = async (planOverride?: 'monthly' | 'yearly') => {
    setCheckoutError(null);
    if (!user) { setShowAuthModal(true); return; }
    const plan = planOverride ?? billing;
    setPolarLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke('polar-checkout', { body: { plan } });
      if (error || !data?.url) throw error || new Error('No checkout URL returned');
      window.location.href = data.url;
    } catch {
      setCheckoutError("Couldn't start checkout. Please try again in a moment, or email us.");
      setPolarLoading(false);
    }
  };

  const bg = isDarkMode ? 'bg-zinc-950 text-zinc-50' : 'bg-zinc-50 text-zinc-900';
  const muted = isDarkMode ? 'text-zinc-400' : 'text-zinc-500';
  const card = isDarkMode ? 'bg-zinc-900 border-zinc-800' : 'bg-white border-zinc-200';

  return (
    <div className={`min-h-screen w-full ${bg}`}>
      <nav className="sticky top-0 z-10 border-b border-zinc-100 dark:border-zinc-900 bg-white/80 dark:bg-zinc-950/80 backdrop-blur-sm px-6 py-4 flex items-center justify-between">
        <a href="/" className="flex items-center gap-2 hover:opacity-70 transition-opacity">
          <Clock size={20} />
          <span className="font-semibold tracking-tight text-sm">Minimal Clock</span>
        </a>
        <a href="/" className="text-sm font-medium px-4 py-2 rounded-full hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors">
          ← Back to app
        </a>
      </nav>

      <div className="max-w-2xl mx-auto px-6 pt-16 pb-6 text-center">
        <h1 className="text-4xl sm:text-5xl font-bold tracking-tight mb-4">Pricing</h1>
        <p className={`text-lg leading-relaxed ${muted}`}>
          Minimal Clock is free on every platform. Minimal Clock Pro adds optional
          personalization on top of the free app.
        </p>
      </div>

      <div className="max-w-4xl mx-auto px-6 pb-8 grid sm:grid-cols-2 gap-6">
        {/* Free plan */}
        <div className={`border rounded-3xl p-8 flex flex-col ${card}`}>
          <h2 className="text-xl font-semibold mb-1">Free</h2>
          <p className={`text-sm mb-6 ${muted}`}>Everything most people need</p>
          <div className="text-4xl font-bold tracking-tight mb-6">₹0</div>
          <ul className="space-y-3 mb-8 flex-1">
            {[
              'Digital & analog clock, world clocks',
              'Unlimited timers and a stopwatch',
              'Unlimited countdowns, synced across devices',
              'Countdown categories and pinning',
              'Available on iPhone, Android, Mac, Windows, Linux, and the web',
            ].map(f => (
              <li key={f} className="flex items-start gap-2 text-sm">
                <Check size={16} className="mt-0.5 shrink-0 opacity-60" />
                <span>{f}</span>
              </li>
            ))}
          </ul>
          <a
            href="/download"
            className="text-center py-3 rounded-xl border-2 border-current/20 font-medium text-sm hover:bg-zinc-500/10 transition-colors"
          >
            Download free
          </a>
        </div>

        {/* Pro plan */}
        <div className={`border-2 rounded-3xl p-8 flex flex-col relative ${isDarkMode ? 'bg-zinc-900 border-zinc-50' : 'bg-white border-zinc-900'}`}>
          <span className="absolute -top-3 left-8 text-xs font-semibold px-3 py-1 rounded-full bg-zinc-900 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900">
            PRO
          </span>
          <h2 className="text-xl font-semibold mb-1">Pro</h2>

          {isActiveSubscriber || (isManualBilling && subscription) ? (
            <>
              <p className={`text-sm mb-6 ${muted}`}>
                {isActiveSubscriber ? "You're already on Pro" : 'Your Pro plan has ended'}
              </p>

              <div className={`flex items-center gap-2 mb-5 px-3 py-2 rounded-xl text-sm font-medium w-fit ${isActiveSubscriber ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'}`}>
                <Check size={16} />
                {isActiveSubscriber ? 'Active' : 'Expired'}
                {subscription?.plan ? ` — billed ${subscription.plan}` : ''}
                {subscription?.pro_until ? ` · ${isActiveSubscriber ? 'ends' : 'ended'} ${new Date(subscription.pro_until).toLocaleDateString()}` : ''}
              </div>

              {isManualBilling && (
                <p className={`text-xs mb-5 ${muted}`}>
                  Paid via UPI (one-time) — this plan doesn't auto-renew. Renew below before or
                  after it {isActiveSubscriber ? 'ends' : 'ended'} to keep Pro.
                </p>
              )}

              <p className={`text-xs mb-4 ${muted}`}>Included with Pro:</p>
              <ul className="space-y-3 mb-8 flex-1">
                {PRO_FEATURES.map(f => (
                  <li key={f} className="flex items-start gap-2 text-sm">
                    <Check size={16} className="mt-0.5 shrink-0" />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>

              {isManualBilling ? (
                <div className="flex flex-col gap-2">
                  <button
                    onClick={() => startCheckout('monthly', 'upi')}
                    disabled={checkoutLoading !== null}
                    className="text-center py-3 rounded-xl bg-zinc-900 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900 font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50 cursor-pointer"
                  >
                    {checkoutLoading === 'monthly' ? 'Starting…' : `Renew monthly — ${prices.currency}${prices.monthly}`}
                  </button>
                  <button
                    onClick={() => startCheckout('yearly', 'upi')}
                    disabled={checkoutLoading !== null}
                    className="text-center py-3 rounded-xl border-2 border-current/20 font-medium text-sm hover:bg-zinc-500/10 transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {checkoutLoading === 'yearly' ? 'Starting…' : `Renew yearly — ${prices.currency}${prices.yearly}`}
                  </button>
                </div>
              ) : (
                <button
                  onClick={openBillingPortal}
                  disabled={portalLoading}
                  className="text-center py-3 rounded-xl border-2 border-current/20 font-medium text-sm hover:bg-zinc-500/10 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {portalLoading ? 'Opening…' : 'Manage subscription'}
                </button>
              )}
              {portalError && <p className="text-xs text-red-500 mt-2 text-center">{portalError}</p>}
              {checkoutError && <p className="text-xs text-red-500 mt-2 text-center">{checkoutError}</p>}
            </>
          ) : (
            <>
              <p className={`text-sm mb-6 ${muted}`}>Make it yours</p>

              <div className="flex items-center gap-2 mb-2 bg-zinc-500/10 p-1 rounded-full w-fit">
                <button
                  onClick={() => setBilling('monthly')}
                  className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${billing === 'monthly' ? 'bg-zinc-900 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900' : 'opacity-60'}`}
                >
                  Monthly
                </button>
                <button
                  onClick={() => setBilling('yearly')}
                  className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${billing === 'yearly' ? 'bg-zinc-900 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900' : 'opacity-60'}`}
                >
                  Yearly
                </button>
              </div>

              <div className="mb-1">
                <span className="text-4xl font-bold tracking-tight">
                  {prices.currency}{billing === 'monthly' ? prices.monthly : prices.yearly}
                </span>
                <span className={`text-sm ${muted}`}> / {billing === 'monthly' ? 'month' : 'year'}</span>
              </div>
              {showConvertedPrice && (
                <p className={`text-xs mb-1 ${muted}`}>
                  ≈ {convertedPriceLabel(billing === 'monthly' ? prices.monthly : prices.yearly)} — converted for display;
                  you're charged in USD, exact amount shown at checkout.
                </p>
              )}
              {billing === 'yearly' && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400 mb-5">
                  Equivalent to {prices.currency}{monthlyEquivalent.toFixed(2)}/month — save about {savingsPct}% vs. monthly
                </p>
              )}
              {billing === 'monthly' && <div className="mb-5" />}

              <div className="flex flex-wrap gap-2 mb-6">
                {inIndia ? (
                  <>
                    <PaymentBadge icon={<CardIcon />} label="Card" className={isDarkMode ? 'border-zinc-700' : ''} />
                    <PaymentBadge icon={<UpiIcon />} label="UPI" className={isDarkMode ? 'border-zinc-700' : ''} />
                  </>
                ) : (
                  <>
                    <PaymentBadge icon={<CardIcon />} label="Card" className={isDarkMode ? 'border-zinc-700' : ''} />
                    {POLAR_ROUTE_ENABLED && (
                      <>
                        <PaymentBadge icon={<CashAppPayIcon />} label="Cash App Pay (US)" className={isDarkMode ? 'border-zinc-700' : ''} />
                        <PaymentBadge icon={<AmazonPayIcon />} label="Amazon Pay (US)" className={isDarkMode ? 'border-zinc-700' : ''} />
                      </>
                    )}
                  </>
                )}
              </div>

              <p className={`text-xs mb-4 ${muted}`}>Everything in Free, plus:</p>
              <ul className="space-y-3 mb-8 flex-1">
                {PRO_FEATURES.map(f => (
                  <li key={f} className="flex items-start gap-2 text-sm">
                    <Check size={16} className="mt-0.5 shrink-0" />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>

              <button
                onClick={() => (user ? setShowMethodModal(true) : setShowAuthModal(true))}
                disabled={checkoutLoading !== null || !subscriptionLoaded}
                className="text-center py-3 rounded-xl bg-zinc-900 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900 font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50 cursor-pointer"
              >
                {checkoutLoading !== null ? 'Starting checkout…' : user ? 'Subscribe' : 'Sign in to subscribe'}
              </button>
              {checkoutError && <p className="text-xs text-red-500 mt-2 text-center">{checkoutError}</p>}
            </>
          )}
        </div>
      </div>

      {showAuthModal && (
        <AuthModal isDarkMode={isDarkMode} onClose={() => setShowAuthModal(false)} />
      )}

      {showWelcomeToPro && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className={`max-w-sm w-full p-8 rounded-3xl shadow-2xl text-center ${isDarkMode ? 'bg-zinc-900 text-zinc-50' : 'bg-white text-zinc-900'}`}>
            <div className="text-5xl mb-4">🎉</div>
            <h2 className="text-2xl font-bold tracking-tight mb-2">Welcome to Pro!</h2>
            <p className={`text-sm mb-6 ${muted}`}>
              Custom themes, sounds, countdown animations, and photo backgrounds are all unlocked now.
            </p>
            <a
              href="/"
              className="block text-center py-3 rounded-xl bg-zinc-900 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900 font-medium text-sm hover:opacity-90 transition-opacity"
            >
              Explore perks
            </a>
            <button
              onClick={() => setShowWelcomeToPro(false)}
              className="mt-3 text-xs opacity-50 hover:opacity-80 transition-opacity cursor-pointer"
            >
              Maybe later
            </button>
          </div>
        </div>
      )}

      {showMethodModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => !checkoutLoading && setShowMethodModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`max-w-lg w-full p-6 sm:p-8 rounded-3xl shadow-2xl my-auto ${isDarkMode ? 'bg-zinc-900 text-zinc-50' : 'bg-white text-zinc-900'}`}
          >
            <h2 className="text-xl font-bold mb-1 tracking-tight text-center">How do you want to pay?</h2>
            <p className={`text-sm mb-6 text-center ${muted}`}>
              {prices.currency}{billing === 'monthly' ? prices.monthly : prices.yearly} / {billing === 'monthly' ? 'month' : 'year'}
            </p>
            <div className="grid sm:grid-cols-2 gap-4">
              <button
                onClick={() => {
                  setMethod('card');
                  // India: this recurring charge is commonly set up via a
                  // UPI AutoPay mandate at Kelviq's own checkout, not just a
                  // card — show the mandate-ceiling warning first (see
                  // requirement: never for non-India).
                  if (inIndia) setShowMandateWarning(true);
                  else startCheckout(billing, 'card');
                }}
                disabled={checkoutLoading !== null}
                className={`text-left p-5 rounded-2xl border-2 transition-colors disabled:opacity-50 cursor-pointer ${isDarkMode ? 'border-zinc-700 hover:border-zinc-50' : 'border-zinc-200 hover:border-zinc-900'}`}
              >
                <div className="font-semibold mb-1 flex items-center gap-2">
                  <CardIcon />
                  <span>{inIndia ? 'Auto-renew (Card / UPI AutoPay)' : 'Card'}</span>
                </div>
                <p className={`text-xs leading-relaxed ${muted}`}>
                  Auto-renews every {billing === 'monthly' ? 'month' : 'year'} until you cancel.
                  No need to remember to renew.
                </p>
              </button>
              <button
                onClick={() => { setMethod('upi'); startCheckout(billing, 'upi'); }}
                disabled={checkoutLoading !== null}
                className={`text-left p-5 rounded-2xl border-2 transition-colors disabled:opacity-50 cursor-pointer ${isDarkMode ? 'border-zinc-700 hover:border-zinc-50' : 'border-zinc-200 hover:border-zinc-900'}`}
              >
                <div className="font-semibold mb-1 flex items-center gap-2">
                  <UpiIcon />
                  <span>UPI (one-time)</span>
                </div>
                <p className={`text-xs leading-relaxed ${muted}`}>
                  One-time payment, no autopay mandate. Does <strong className="text-current">not</strong> auto-renew
                  — you'll renew it manually from this page.
                </p>
              </button>
            </div>

            {POLAR_ROUTE_ENABLED && (
              <button
                onClick={() => startPolarCheckout(billing)}
                disabled={checkoutLoading !== null || polarLoading}
                className={`mt-4 w-full text-left p-5 rounded-2xl border-2 transition-colors disabled:opacity-50 cursor-pointer ${isDarkMode ? 'border-zinc-700 hover:border-zinc-50' : 'border-zinc-200 hover:border-zinc-900'}`}
              >
                <div className="font-semibold mb-1 flex items-center gap-2 flex-wrap">
                  <CardIcon />
                  {!inIndia && (<><CashAppPayIcon /><AmazonPayIcon /></>)}
                  <span>{inIndia ? 'Card (via Polar)' : 'Card, Cash App Pay, or Amazon Pay (via Polar)'}</span>
                </div>
                <p className={`text-xs leading-relaxed ${muted}`}>
                  {polarLoading ? 'Starting…' : (
                    <>
                      {polarCurrencySymbol}{polarPrice.toLocaleString(inIndia ? 'en-IN' : 'en-US')} / {billing === 'monthly' ? 'month' : 'year'}
                      {polarConverted && <> (≈ {polarConverted})</>}{' '}
                      — includes a {polarTrialLabel} free trial, then priced higher than the Card/UPI route
                      above to cover Polar's processing fees.
                      {!inIndia && ' Cash App Pay and Amazon Pay show automatically for US customers paying in USD.'}
                      {inIndia && ' Cash App Pay and Amazon Pay are US/USD-only on Polar and will not appear for an India checkout.'}
                    </>
                  )}
                </p>
              </button>
            )}

            {checkoutLoading !== null && <p className={`text-xs mt-4 text-center ${muted}`}>Starting checkout…</p>}
            {checkoutError && <p className="text-xs text-red-500 mt-4 text-center">{checkoutError}</p>}
            <button
              onClick={() => setShowMethodModal(false)}
              disabled={checkoutLoading !== null}
              className="mt-4 w-full py-2 font-medium hover:opacity-60 transition-opacity cursor-pointer text-sm opacity-50 disabled:opacity-30"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {showMandateWarning && inIndia && (
        <div
          className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setShowMandateWarning(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`max-w-md w-full p-6 sm:p-8 rounded-3xl shadow-2xl my-auto ${isDarkMode ? 'bg-zinc-900 text-zinc-50' : 'bg-white text-zinc-900'}`}
          >
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle size={20} className="text-amber-500 shrink-0" />
              <h2 className="text-lg font-bold tracking-tight">Before you set up auto-renew</h2>
            </div>
            <p className="text-sm leading-relaxed mb-3">
              Your bank or UPI app may show a maximum authorisation limit of up to{' '}
              <strong className="text-current">₹{UPI_MANDATE_MAX_INR.toLocaleString('en-IN')}</strong> when you approve
              this mandate.
            </p>
            <p className="text-sm leading-relaxed mb-3">
              That ₹{UPI_MANDATE_MAX_INR.toLocaleString('en-IN')} is just the <strong className="text-current">ceiling your
              bank allows</strong> for this type of mandate — it is <strong className="text-current">not the price</strong> and
              you will <strong className="text-current">not be charged that amount now or ever</strong>.
            </p>
            <p className="text-sm leading-relaxed mb-6">
              We will only actually charge{' '}
              <strong className="text-current">₹{billing === 'monthly' ? PRICING.IN.monthly : PRICING.IN.yearly}
                {billing === 'monthly' ? '/month' : '/year'}</strong>
              {billing === 'monthly'
                ? ` (or ₹${PRICING.IN.yearly}/year if you switch to yearly billing).`
                : ` (or ₹${PRICING.IN.monthly}/month if you switch to monthly billing).`}
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => { setShowMandateWarning(false); startCheckout(billing, 'card'); }}
                disabled={checkoutLoading !== null}
                className="text-center py-3 rounded-xl bg-zinc-900 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900 font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50 cursor-pointer"
              >
                {checkoutLoading !== null ? 'Starting…' : 'I understand, continue'}
              </button>
              <button
                onClick={() => setShowMandateWarning(false)}
                disabled={checkoutLoading !== null}
                className="text-center py-2 font-medium text-sm opacity-50 hover:opacity-80 transition-opacity cursor-pointer disabled:opacity-30"
              >
                Go back
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="max-w-2xl mx-auto px-6 pb-10">
        <div className={`border rounded-2xl p-6 text-sm leading-relaxed ${card} ${muted}`}>
          <p className="mb-2">
            <strong className="text-current">Pro is in development.</strong> The features listed
            above are being built for the app and website; none are available to purchase yet.
            This page exists so the price and feature list are public ahead of launch. Payments
            are processed by{' '}
            <a href="https://kelviq.com" target="_blank" rel="noopener noreferrer" className="underline">Kelviq</a>.
          </p>
          <p className="mb-2">
            India sees INR pricing; everywhere else sees the US Dollar price, converted into your
            local currency for display only — the actual charge is in USD (resolved by Kelviq from
            your location) and may differ slightly from the converted figure shown, with taxes
            included at checkout. Card payments renew automatically until cancelled; UPI payments
            are one-time and renew manually — see the{' '}
            <a href="/terms" className="underline">Terms of Service</a> and{' '}
            <a href="/refund" className="underline">Refund Policy</a> for details.
          </p>
          {POLAR_ROUTE_ENABLED && (
            <p>
              A Card option via{' '}
              <a href="https://polar.sh" target="_blank" rel="noopener noreferrer" className="underline">Polar</a>{' '}
              is also offered (₹199/month or ₹1,249/year in India, $4.49/month or $14.99/year
              elsewhere), at a higher price than the Kelviq route above to cover Polar's processing
              fees, with a free trial (1 week monthly, 2 weeks yearly). Cash App Pay and Amazon Pay
              only appear automatically for customers paying in USD from the United States (Amazon
              Pay also Germany), per Polar's own checkout — they will not appear for an India checkout.
            </p>
          )}
        </div>
      </div>

      <div className="max-w-2xl mx-auto px-6 pb-16">
        <div className={`border rounded-2xl p-6 ${card}`}>
          <h2 className="text-lg font-semibold mb-2">Questions</h2>
          <p className={`text-sm leading-relaxed ${muted} mb-4`}>
            Have a question about Pro or pricing? Reach out and we'll get back to you.
          </p>
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-zinc-900 dark:bg-zinc-50 text-zinc-50 dark:text-zinc-900 font-medium text-sm hover:opacity-80 transition-opacity"
          >
            {SUPPORT_EMAIL}
          </a>
        </div>
      </div>

      <p className={`text-xs text-center pb-10 ${muted}`}>
        Minimal Clock &copy; 2026 Ivaan.CC &mdash; Made by <a href="https://ivaan.cc" target="_blank" rel="noopener noreferrer" className="underline">@ImJustIvaan</a>
      </p>
    </div>
  );
}
