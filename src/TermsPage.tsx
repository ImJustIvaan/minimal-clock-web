import { useState } from 'react';

const EFFECTIVE_DATE = 'December 16, 2026';
const CONTACT_EMAIL = 'minimalclock@ivaan.cc';

export default function TermsPage() {
  const [isDarkMode] = useState(() => {
    try {
      const saved = localStorage.getItem('isDarkMode');
      if (saved !== null) return JSON.parse(saved);
    } catch {}
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  const bg = isDarkMode ? 'bg-zinc-950 text-zinc-50' : 'bg-zinc-50 text-zinc-900';
  const muted = isDarkMode ? 'text-zinc-400' : 'text-zinc-500';
  const heading = isDarkMode ? 'text-zinc-100' : 'text-zinc-800';
  const link = isDarkMode ? 'text-zinc-100 underline' : 'text-zinc-900 underline';

  return (
    <div className={`min-h-screen w-full ${bg}`}>
      <div className="max-w-2xl mx-auto px-6 py-16">
        <a href="/" className={`text-sm ${muted} hover:${heading}`}>&larr; Back to Minimal Clock</a>

        <h1 className="text-3xl font-semibold mt-6 mb-2">Terms of Service</h1>
        <p className={`text-sm ${muted} mb-10`}>Effective {EFFECTIVE_DATE}</p>

        <div className="space-y-8 leading-relaxed">
          <p>
            These terms cover your use of Minimal Clock, including the free app and the
            paid Minimal Clock Pro subscription. By using Minimal Clock you agree to them.
          </p>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>The free app</h2>
            <p>
              Minimal Clock's core features — the clock, world clocks, timer, stopwatch, and
              countdowns — are free to use. We may change or add free features at any time.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>Minimal Clock Pro</h2>
            <p>
              Minimal Clock Pro is an optional paid subscription that unlocks additional
              customization features. Pro is billed either monthly or yearly, at the price
              shown on the <a href="/pricing" className={link}>Pricing page</a> at the time
              you subscribe. Prices may change going forward; we'll give notice before any
              change applies to an existing subscription.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>Billing and auto-renewal</h2>
            <p>
              Pro subscriptions renew automatically at the end of each billing period (monthly
              or yearly) until you cancel. You authorize us, through our payment processor, to
              charge your chosen payment method for each renewal. You can cancel at any time
              before the next renewal date to stop future charges; your access continues until
              the end of the period you already paid for.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>Payment processing</h2>
            <p>
              Payments for Minimal Clock Pro are processed by{' '}
              <a href="https://dodopayments.com" target="_blank" rel="noreferrer" className={link}>Dodo Payments</a>,
              acting as our merchant of record. Dodo Payments handles your payment details and
              the checkout process; we do not store your card or payment information ourselves.
              Refunds are handled under our{' '}
              <a href="/refund" className={link}>Refund Policy</a>.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>Cancellation</h2>
            <p>
              You may cancel your Pro subscription at any time from the app or by emailing{' '}
              <a href={`mailto:${CONTACT_EMAIL}`} className={link}>{CONTACT_EMAIL}</a>. We may
              also suspend or cancel Pro access if a payment fails and isn't resolved within a
              reasonable time.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>Acceptable use</h2>
            <p>
              Don't misuse Minimal Clock — don't try to break it, reverse-engineer the paid
              features to bypass payment, or use it in a way that disrupts the service for
              other users.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>No warranty</h2>
            <p>
              Minimal Clock is provided "as is," without warranties of any kind. We don't
              guarantee the app will be uninterrupted or error-free.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>Changes to these terms</h2>
            <p>
              We may update these terms from time to time. If we make material changes, we'll
              post the updated terms here with a new effective date.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>Contact</h2>
            <p>
              Questions about these terms: {' '}
              <a href={`mailto:${CONTACT_EMAIL}`} className={link}>{CONTACT_EMAIL}</a>.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
