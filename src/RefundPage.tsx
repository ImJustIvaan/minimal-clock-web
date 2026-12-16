import { useState } from 'react';

const EFFECTIVE_DATE = 'December 16, 2026';
const CONTACT_EMAIL = 'minimalclock@ivaan.cc';

export default function RefundPage() {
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

        <h1 className="text-3xl font-semibold mt-6 mb-2">Refund Policy</h1>
        <p className={`text-sm ${muted} mb-10`}>Effective {EFFECTIVE_DATE}</p>

        <div className="space-y-8 leading-relaxed">
          <p>
            This policy covers paid subscriptions to Minimal Clock Pro, purchased through this
            website or the Minimal Clock apps. The free version of Minimal Clock has no charges
            and nothing here applies to it.
          </p>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>14-day money-back guarantee</h2>
            <p>
              If you're not happy with Minimal Clock Pro for any reason, email{' '}
              <a href={`mailto:${CONTACT_EMAIL}`} className={link}>{CONTACT_EMAIL}</a>{' '}
              within 14 days of your purchase or renewal charge, and you'll get a full refund —
              no questions asked. Refunds are issued to the original payment method and are
              typically processed within a few business days by our payment processor,{' '}
              <a href="https://dodopayments.com" target="_blank" rel="noreferrer" className={link}>Dodo Payments</a>.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>After 14 days</h2>
            <p>
              Charges older than 14 days aren't refunded automatically, including renewal charges
              you didn't mean to let happen. If something went wrong on our end — a bug prevented
              you from using a Pro feature, or you were charged in error — email us and we'll
              make it right, including a refund where that's the fair outcome.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>Cancelling your subscription</h2>
            <p>
              You can cancel Minimal Clock Pro at any time from the app or by emailing{' '}
              <a href={`mailto:${CONTACT_EMAIL}`} className={link}>{CONTACT_EMAIL}</a>. Cancelling
              stops future renewals — you keep Pro features until the end of the period you've
              already paid for, and you won't be charged again after that.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>How refunds are issued</h2>
            <p>
              All payments for Minimal Clock Pro are processed by Dodo Payments, our merchant of
              record. Approved refunds are returned to the card or payment method you used to
              pay, and may take a few additional business days to appear depending on your bank
              or card issuer.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>Changes to this policy</h2>
            <p>
              If this policy changes, the updated version will be posted here with a new
              effective date at the top.
            </p>
          </section>

          <section>
            <h2 className={`text-lg font-medium mb-2 ${heading}`}>Contact</h2>
            <p>
              Questions about a charge or a refund: {' '}
              <a href={`mailto:${CONTACT_EMAIL}`} className={link}>{CONTACT_EMAIL}</a>.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
