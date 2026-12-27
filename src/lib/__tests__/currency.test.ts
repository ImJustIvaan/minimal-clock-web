// Run with: node --experimental-strip-types --test src/lib/__tests__/currency.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roundForDisplay, formatCurrency, fetchUsdExchangeRate, isIndia } from '../currency.ts';

test('isIndia: only IN (case-insensitive) counts as India', () => {
  assert.equal(isIndia('IN'), true);
  assert.equal(isIndia('in'), true);
  assert.equal(isIndia('US'), false);
  assert.equal(isIndia('DE'), false);
  assert.equal(isIndia(''), false);
});

test('roundForDisplay: 2 decimals for most currencies', () => {
  assert.equal(roundForDisplay(2.987, 'USD'), 2.99);
  assert.equal(roundForDisplay(2.987, 'EUR'), 2.99);
});

test('roundForDisplay: 0 decimals for zero-decimal currencies like JPY', () => {
  assert.equal(roundForDisplay(298.7, 'JPY'), 299);
});

test('formatCurrency: produces a currency-formatted string without throwing on a valid code', () => {
  const out = formatCurrency(2.99, 'USD');
  assert.ok(out.includes('2.99') || out.includes('3'));
});

test('formatCurrency: falls back gracefully for a nonsense currency code instead of throwing', () => {
  const out = formatCurrency(5, 'NOTACODE');
  assert.ok(typeof out === 'string' && out.length > 0);
});

test('fetchUsdExchangeRate: USD to USD is always exactly 1 with no network call', async () => {
  const rate = await fetchUsdExchangeRate('usd');
  assert.equal(rate, 1);
});

test('fetchUsdExchangeRate: returns null (never throws) when fetch fails', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('network down'); }) as typeof fetch;
  try {
    const rate = await fetchUsdExchangeRate('EUR');
    assert.equal(rate, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchUsdExchangeRate: returns null for a currency missing from the API response', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ rates: { EUR: 0.9 } }), { status: 200 })) as typeof fetch;
  try {
    const rate = await fetchUsdExchangeRate('ZZZ');
    assert.equal(rate, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
