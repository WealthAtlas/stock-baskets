import { expect, test } from 'vitest';
import { askFrom } from './prices';
import { MARKETS, momentIn, todayIn } from './markets';
import { read } from './scripts';
import { due, message } from './watch';

const at = (text: string) => Date.parse(`2026-${text}:00Z`);

test('when a look is due', () => {
  const london = [MARKETS.GBP];
  const asked: [string, string, boolean][] = [
    ['12-29T07:59', '12-28T17:01', false], // before it opens
    ['12-29T08:00', '12-28T17:01', true],
    ['12-29T17:05', '12-29T16:40', true], // once after the close
    ['12-29T17:40', '12-29T17:05', false],
    ['12-27T12:00', '12-25T12:00', true], // closed through Friday's close
    ['12-27T12:00', '12-26T12:00', false],
  ];
  for (const [now, last, is] of asked) expect(due(london, at(last), at(now)), now).toBe(is);
  expect(due([...london, MARKETS.USD], at('12-29T17:05'), at('12-29T20:00'))).toBe(true);
  expect(due(london, null, at('12-27T03:00'))).toBe(true);
});

test('the hours and the day at an exchange, in summer too', () => {
  const opens = (code: string, day: string) =>
    new Date(momentIn(MARKETS[code], day, MARKETS[code].hours[0])).toISOString().slice(11, 16);
  expect([opens('USD', '2026-03-06'), opens('USD', '2026-03-09')]).toEqual(['14:30', '13:30']);
  expect([opens('GBP', '2026-07-01'), opens('INR', '2026-07-01')]).toEqual(['07:00', '03:45']);
  const evening = new Date('2026-12-29T19:00:00Z');
  expect(todayIn(MARKETS.INR, evening)).toBe('2026-12-30');
  expect(todayIn(MARKETS.USD, evening)).toBe('2026-12-29');
});

test('a long message fits, the most urgent first', () => {
  const many = Array.from({ length: 20 }, (_, n) => ({
    symbol: `S${n}`,
    verdict: 'buy',
    text: 'é'.repeat(400),
  }));
  const text = message([...many, { symbol: 'Z', verdict: 'sell', text: 'Fraud' }], new Map());
  expect(text.startsWith('Sell: Z. Fraud')).toBe(true);
  expect(new TextEncoder().encode(text).length).toBeLessThan(4096);
  expect(text).toContain('more in the app');
});

test('only missing days are asked for', () => {
  const s = { basket_id: 1, symbol: 'A', script: '', currency: 'GBP', needed: '2026-06-01' };
  expect(askFrom({ ...s, asked_from: null, last: null })).toBe('2026-06-01');
  expect(askFrom({ ...s, asked_from: '2026-06-01', last: '2026-12-20' })).toBe('2026-12-13');
  expect(askFrom({ ...s, asked_from: '2026-07-01', last: '2026-12-20' })).toBe('2026-06-01');
});

test('a broken script never gives a price', () => {
  const since = '2026-12-01';
  const until = '2026-12-29';
  const good = { prices: { '2026-11-30': 1, '2026-12-28': 5 }, name: 'A' };
  expect(read(good, since, until).prices).toEqual({ '2026-12-28': 5 });
  for (const wrong of [
    5,
    null,
    [],
    { prices: [] },
    { prices: {} },
    { prices: { '2026-11-30': 1 } },
    { prices: { '28/12/2026': 1 } },
    { prices: { '2026-12-28': '5' } },
    { prices: { '2026-12-28': 0 } },
    { ...good, splits: { '2026-12-28': -1 } },
  ])
    expect(() => read(wrong, since, until), JSON.stringify(wrong)).toThrow();
});
