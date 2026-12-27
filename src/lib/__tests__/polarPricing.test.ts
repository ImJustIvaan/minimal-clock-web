// Run with: node --experimental-strip-types --test src/lib/__tests__/polarPricing.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePolarGrossPrice, computePolarNetUsd, POLAR_FEE_PERCENT, POLAR_FEE_FIXED_USD } from '../polarPricing.ts';

test('computePolarGrossPrice: monthly $2.99 target net rounds to a clean .99 price point', () => {
  const price = computePolarGrossPrice(2.99);
  assert.ok(price > 2.99, 'Polar price must be higher than the base route to cover its extra fees');
  assert.equal(Math.round((price % 1) * 100), 99, 'should land on a clean X.99 price point');
});

test('computePolarGrossPrice: yearly $12.99 target net rounds to a clean .99 price point', () => {
  const price = computePolarGrossPrice(12.99);
  assert.ok(price > 12.99);
  assert.equal(Math.round((price % 1) * 100), 99);
});

test('computePolarNetUsd is the inverse of the fee formula (net received from a given gross charge)', () => {
  const gross = 3.99;
  const net = computePolarNetUsd(gross);
  const expected = gross * (1 - POLAR_FEE_PERCENT) - POLAR_FEE_FIXED_USD;
  assert.equal(net, Math.round(expected * 100) / 100);
});

test('the clean price point never nets less than the original target (rounding never shortchanges the business)', () => {
  for (const target of [2.99, 5, 9.99, 12.99, 29.99]) {
    const price = computePolarGrossPrice(target);
    const actualNet = computePolarNetUsd(price);
    assert.ok(actualNet >= target - 0.02, `net ${actualNet} should be >= target ${target} (within rounding)`);
  }
});

test('amounts at or above $20 round to a clean whole-dollar price point', () => {
  const price = computePolarGrossPrice(19.5);
  assert.equal(price % 1, 0);
});
