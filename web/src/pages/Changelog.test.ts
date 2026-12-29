import { describe, expect, it } from 'vitest';
import { money, pct, points, type BasketEvent } from '../api';
import { atlasLine, told } from './Changelog';

const event: BasketEvent = {
  type: 'event',
  id: 1,
  day: '2026-12-29',
  kind: 'money_out',
  amount: 124300,
  symbol: '',
  quantity: 0,
  note: '',
  by_script: false,
  units: -12.4,
  final: true,
};

describe('the line for Wealth Atlas', () => {
  it('says what to type', () => {
    expect(atlasLine(event, 'INR')).toBe('Wealth Atlas: Sell 12.4 units, ₹1,24,300.00');
  });
  it('warns while the units can change, and when they are unknown', () => {
    expect(atlasLine({ ...event, final: false }, 'INR')).toContain('can still change');
    expect(atlasLine({ ...event, units: null }, 'INR')).toContain('unknown');
  });
  it('is only there for money in and out', () => {
    const buy: BasketEvent = {
      ...event,
      kind: 'buy',
      symbol: 'ABC.NS',
      quantity: 40,
      units: undefined,
    };
    expect(atlasLine(buy, 'INR')).toBeNull();
    expect(told(buy, 'INR')).toBe('Bought 40 ABC for ₹1,24,300.00');
  });
});

it('shows unknown as a dash, never as 0', () => {
  expect([money(null, 'USD'), pct(null)]).toEqual(['—', '—']);
  expect([pct(-3), pct(0.01)]).toEqual(['−3.0%', '0.0%']);
  expect([points(null), points(2.34)]).toEqual(['—', '+2.3']);
});
