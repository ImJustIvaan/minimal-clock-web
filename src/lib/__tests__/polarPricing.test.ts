// Run with: node --experimental-strip-types --test src/lib/__tests__/polarPricing.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePolarNetUsd,
  POLAR_FEE_PERCENT,
  POLAR_FEE_FIXED_USD,
  POLAR_PRICE_INR_MONTHLY,
  POLAR_PRICE_INR_YEARLY,
  POLAR_PRICE_USD_MONTHLY,
  POLAR_PRICE_USD_YEARLY,
  POLAR_TRIAL_MONTHLY_DAYS,
  POLAR_TRIAL_YEARLY_DAYS,
} from '../polarPricing.ts';

test('the actual configured Polar prices are higher than the base route, as intended', () => {
  assert.ok(POLAR_PRICE_INR_MONTHLY > 99, 'Polar INR monthly should exceed the base Rs99');
  assert.ok(POLAR_PRICE_INR_YEARLY > 999, 'Polar INR yearly should exceed the base Rs999');
  assert.ok(POLAR_PRICE_USD_MONTHLY > 2.99, 'Polar USD monthly should exceed the base $2.99');
  assert.ok(POLAR_PRICE_USD_YEARLY > 12.99, 'Polar USD yearly should exceed the base $12.99');
});

test('trial lengths match the Polar dashboard: 1 week monthly, 2 weeks yearly', () => {
  assert.equal(POLAR_TRIAL_MONTHLY_DAYS, 7);
  assert.equal(POLAR_TRIAL_YEARLY_DAYS, 14);
});

test('computePolarNetUsd on the real $4.49 monthly price, assumed Starter fee', () => {
  const net = computePolarNetUsd(POLAR_PRICE_USD_MONTHLY);
  const expected = Math.round((POLAR_PRICE_USD_MONTHLY * (1 - POLAR_FEE_PERCENT) - POLAR_FEE_FIXED_USD) * 100) / 100;
  assert.equal(net, expected);
  assert.ok(net > 0, 'net should be positive at this price point');
});

test('computePolarNetUsd on the real $14.99 yearly price, assumed Starter fee', () => {
  const net = computePolarNetUsd(POLAR_PRICE_USD_YEARLY);
  const expected = Math.round((POLAR_PRICE_USD_YEARLY * (1 - POLAR_FEE_PERCENT) - POLAR_FEE_FIXED_USD) * 100) / 100;
  assert.equal(net, expected);
  assert.ok(net > 0);
});

test('computePolarNetUsd is a pure function of its gross input and the fee constants', () => {
  const gross = 9.99;
  const net = computePolarNetUsd(gross);
  assert.equal(net, Math.round((gross * (1 - POLAR_FEE_PERCENT) - POLAR_FEE_FIXED_USD) * 100) / 100);
});
