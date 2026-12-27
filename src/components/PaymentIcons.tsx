// Small inline SVG payment-method badges — no hotlinked logos, kept
// self-contained so they render consistently regardless of network
// conditions and match the existing design (rounded, border, text label
// always alongside the icon so meaning never depends on icon shape alone).

import type { ReactNode } from 'react';

type IconProps = { className?: string };

function IconFrame({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center justify-center shrink-0 ${className ?? ''}`} aria-hidden="true">
      {children}
    </span>
  );
}

export function CardIcon({ className }: IconProps) {
  return (
    <IconFrame className={className}>
      <svg viewBox="0 0 24 16" width="20" height="14" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="0.5" y="0.5" width="23" height="15" rx="2.5" stroke="currentColor" strokeWidth="1.2" />
        <rect x="0.5" y="4" width="23" height="3" fill="currentColor" />
        <rect x="2.5" y="10.5" width="6" height="1.6" rx="0.8" fill="currentColor" opacity="0.6" />
      </svg>
    </IconFrame>
  );
}

export function UpiIcon({ className }: IconProps) {
  return (
    <IconFrame className={className}>
      <svg viewBox="0 0 24 16" width="20" height="14" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="0.5" y="0.5" width="23" height="15" rx="2.5" stroke="currentColor" strokeWidth="1.2" />
        <text x="12" y="11" textAnchor="middle" fontSize="7" fontWeight="700" fill="currentColor" fontFamily="system-ui, sans-serif">UPI</text>
      </svg>
    </IconFrame>
  );
}

export function CashAppPayIcon({ className }: IconProps) {
  return (
    <IconFrame className={className}>
      <svg viewBox="0 0 24 16" width="20" height="14" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="0.5" y="0.5" width="23" height="15" rx="2.5" stroke="currentColor" strokeWidth="1.2" />
        <text x="12" y="11" textAnchor="middle" fontSize="6.5" fontWeight="700" fill="currentColor" fontFamily="system-ui, sans-serif">$</text>
      </svg>
    </IconFrame>
  );
}

export function AmazonPayIcon({ className }: IconProps) {
  return (
    <IconFrame className={className}>
      <svg viewBox="0 0 24 16" width="20" height="14" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="0.5" y="0.5" width="23" height="15" rx="2.5" stroke="currentColor" strokeWidth="1.2" />
        <text x="12" y="11" textAnchor="middle" fontSize="6" fontWeight="700" fill="currentColor" fontFamily="system-ui, sans-serif">amzn</text>
      </svg>
    </IconFrame>
  );
}

/** A labeled payment-method badge — icon is decorative (aria-hidden), the
 * visible text label is what actually conveys the method, so meaning never
 * depends on recognizing an icon shape. */
export function PaymentBadge({ icon, label, className }: { icon: ReactNode; label: string; className?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium border-current/15 ${className ?? ''}`}
      role="group"
      aria-label={label}
    >
      {icon}
      <span>{label}</span>
    </span>
  );
}
