import { useState, useEffect } from 'react';
import { Check, Clock } from 'lucide-react';
import { supabase } from './lib/supabaseClient';
import { useAuth } from './lib/useAuth';
import AuthModal from './components/AuthModal';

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

export default function PricingPage() {
  const [isDarkMode] = useState(() => {
    try {
      const saved = localStorage.getItem('isDarkMode');
      if (saved !== null) return JSON.parse(saved);
    } catch {}
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const [billing, setBilling] = useState<'monthly' | 'yearly'>('monthly');
  const { user } = useAuth();
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [region, setRegion] = useState<'IN' | 'US'>('IN');
  const [subscription, setSubscription] = useState<{ is_pro: boolean; plan: string | null; pro_until: string | null; gateway: string | null } | null>(null);
  const [subscriptionLoaded, setSubscriptionLoaded] = useState(false);
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) { setSubscription(null); setSubscriptionLoaded(true); return; }
    let cancelled = false;
    setSubscriptionLoaded(false);
    supabase
      .from('subscriptions')
      .select('is_pro, plan, pro_until, gateway')
      .eq('user_id', user.id)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled) return;
        setSubscription(data ?? null);
        setSubscriptionLoaded(true);
      });
    return () => { cancelled = true; };
  }, [user]);

  const isActiveSubscriber =
    !!subscription?.is_pro &&
    (!subscription.pro_until || new Date(subscription.pro_until) > new Date());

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

  // Best-effort client-side region guess, just for which price to display.
  // Falls back to the India price silently on any failure/timeout.
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    fetch('https://ipapi.co/json/', { signal: controller.signal })
      .then((res) => res.json())
      .then((data) => { if (data?.country_code === 'US') setRegion('US'); })
      .catch(() => {})
      .finally(() => clearTimeout(timeout));
    return () => { controller.abort(); clearTimeout(timeout); };
  }, []);

  const prices = PRICING[region];
  const monthlyEquivalent = prices.yearly / 12;
  const savingsPct = Math.round((1 - monthlyEquivalent / prices.monthly) * 100);

  const startCheckout = async () => {
    setCheckoutError(null);
    if (!user) {
      setShowAuthModal(true);
      return;
    }
    if (isActiveSubscriber) return; // already subscribed — use the billing portal instead
    setCheckoutLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke(CHECKOUT_FUNCTION, {
        body: { plan: billing },
      });
      if (error || !data?.url) throw error || new Error('No checkout URL returned');
      window.location.href = data.url;
    } catch {
      setCheckoutError("Couldn't start checkout. Please try again in a moment, or email us.");
      setCheckoutLoading(false);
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

          {isActiveSubscriber ? (
            <>
              <p className={`text-sm mb-6 ${muted}`}>You're already on Pro</p>

              <div className="flex items-center gap-2 mb-5 px-3 py-2 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-sm font-medium w-fit">
                <Check size={16} />
                Active{subscription?.plan ? ` — billed ${subscription.plan}` : ''}
                {subscription?.pro_until ? ` · ends ${new Date(subscription.pro_until).toLocaleDateString()}` : ''}
              </div>

              <p className={`text-xs mb-4 ${muted}`}>Included with your subscription:</p>
              <ul className="space-y-3 mb-8 flex-1">
                {PRO_FEATURES.map(f => (
                  <li key={f} className="flex items-start gap-2 text-sm">
                    <Check size={16} className="mt-0.5 shrink-0" />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>

              <button
                onClick={openBillingPortal}
                disabled={portalLoading}
                className="text-center py-3 rounded-xl border-2 border-current/20 font-medium text-sm hover:bg-zinc-500/10 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {portalLoading ? 'Opening…' : 'Manage subscription'}
              </button>
              {portalError && <p className="text-xs text-red-500 mt-2 text-center">{portalError}</p>}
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
              {billing === 'yearly' && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400 mb-5">
                  Equivalent to {prices.currency}{monthlyEquivalent.toFixed(2)}/month — save about {savingsPct}% vs. monthly
                </p>
              )}
              {billing === 'monthly' && <div className="mb-5" />}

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
                onClick={startCheckout}
                disabled={checkoutLoading || !subscriptionLoaded}
                className="text-center py-3 rounded-xl bg-zinc-900 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900 font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50 cursor-pointer"
              >
                {checkoutLoading ? 'Starting checkout…' : user ? 'Subscribe' : 'Sign in to subscribe'}
              </button>
              {checkoutError && <p className="text-xs text-red-500 mt-2 text-center">{checkoutError}</p>}
            </>
          )}
        </div>
      </div>

      {showAuthModal && (
        <AuthModal isDarkMode={isDarkMode} onClose={() => setShowAuthModal(false)} />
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
          <p>
            Prices are shown in Indian Rupees (INR) or US Dollars (USD) based on your location,
            and may differ slightly from what's shown here with taxes included at checkout.
            Subscriptions renew
            automatically until cancelled — see the{' '}
            <a href="/terms" className="underline">Terms of Service</a> and{' '}
            <a href="/refund" className="underline">Refund Policy</a> for details.
          </p>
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
