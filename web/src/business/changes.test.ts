import { describe, expect, it } from 'vitest';
import { compare, type Alert } from './alerts';
import { check, missingCash } from './changes';
import type { Event, Kind } from './growth';
import { read } from './upload';

const TODAY = '2026-03-10';
const ev = (id: number, day: string, kind: Kind, amount = 0, symbol = '', quantity = 0): Event => ({
  id,
  day: `2026-03-${day}`,
  kind,
  amount,
  symbol,
  quantity,
  note: '',
});
const IN = ev(1, '02', 'money_in', 1000);
const BUY = ev(2, '03', 'buy', 600, 'A', 6);

describe('what may be recorded', () => {
  const why =
    (...events: Event[]) =>
    () =>
      check(events, TODAY);

  it('is what could have happened', () => {
    expect(
      why(IN, BUY, ev(3, '04', 'sell', 400, 'A', 6), ev(4, '05', 'dividend', 5, 'A'))
    ).not.toThrow();
    expect(why(IN, ev(2, '03', 'buy', 1000.004, 'A', 1))).not.toThrow(); // rounding
    expect(why(IN, BUY, ev(3, '10', 'dividend', 5, 'A'))).not.toThrow(); // today
    // on one day it counts what was recorded first, in whatever order they come
    expect(why(IN, ev(3, '03', 'sell', 700, 'A', 6), BUY)).not.toThrow();
    expect(why(IN, ev(3, '03', 'buy', 600, 'A', 6), ev(2, '03', 'sell', 9, 'A', 6))).toThrow(
      'sold'
    );
  });

  it('is refused with the reason', () => {
    expect(why(ev(1, '11', 'money_in', 5))).toThrow('11 Mar 2026 is in the future');
    expect(why({ ...IN, amount: 0 })).toThrow('The amount must be more than 0');
    expect(why({ ...IN, amount: NaN })).toThrow('The amount must be more than 0');
    expect(why(IN, { ...BUY, quantity: 0 })).toThrow('The quantity must be more than 0');
    expect(why(IN, BUY, ev(3, '04', 'sell', 900, 'A', 7.5))).toThrow(
      '4 Mar 2026: 7.5 A sold, but only 6 held that day'
    );
    expect(why(IN, ev(3, '04', 'dividend', 5, 'A'))).toThrow('was not bought by then');
    expect(why(IN, BUY, ev(3, '04', 'money_out', 1234.5))).toThrow(
      '4 Mar 2026: 1,234.50 taken out, but only 400.00 cash in the basket'
    );
  });

  it('finds a later event that a correction made impossible', () => {
    const later = ev(3, '05', 'buy', 400, 'B', 1);
    expect(why(IN, BUY, later)).not.toThrow();
    expect(why(IN, { ...BUY, amount: 700 }, later)).toThrow('5 Mar 2026: 400.00 spent');
  });
});

it('finds what is missing for a buy, and leaves cash that a later event spends', () => {
  expect(missingCash([IN, BUY], BUY)).toBe(0);
  expect(missingCash([BUY], BUY)).toBe(600);
  expect(missingCash([IN, { ...BUY, amount: 1200 }], BUY)).toBe(200);
  expect(missingCash([IN, BUY, ev(3, '05', 'buy', 700, 'B', 1)], BUY)).toBe(300);
});

describe('uploaded prices', () => {
  it('come from a file or are pasted', () => {
    const text =
      '\ufeffDate,Price\n2026-12-24, 100.5\n\n2026-12-23\t99\n2026-12-22,"1,234.50"\r\n2026-12-21,\n';
    expect([...read(text)]).toEqual([
      ['2026-12-24', 100.5],
      ['2026-12-23', 99],
      ['2026-12-22', 1234.5],
      ['2026-12-21', null],
    ]);
  });

  it.each([
    '24/12/2026, 5',
    '2026-02-30, 5',
    '2026-12-24, 1,234.50',
    '2026-12-24;100,5',
    '2026-12-24',
    '2026-12-24, abc',
    '2026-12-24, 0x10',
    '2026-12-24, 0',
    '2026-12-24, nan',
  ])('are all refused for one wrong line: %s', line => {
    expect(() => read(line)).toThrow();
    expect(() => read(`2026-12-23, 5\n${line}`)).toThrow();
  });

  it('are refused when there are none, or a day is there twice', () => {
    expect(() => read('')).toThrow('no prices');
    expect(() => read('Date,Price')).toThrow('no prices');
    expect(() => read('2026-12-23, 5\n2026-12-23, 6')).toThrow('twice');
  });
});

describe('an alert', () => {
  const alert = (id: number, symbol: string, gone: string | null = null): Alert => ({
    id,
    basket_id: 1,
    symbol,
    cause: 'review',
    verdict: 'look',
    text: '',
    at: '',
    gone,
    sent: null,
  });
  const found = (...symbols: string[]) => symbols.map(symbol => ({ symbol, cause: 'review' }));
  const told = (saved: Alert[], now: string[], unsure: string[] = []) => {
    const x = compare(saved, found(...now), new Set(unsure), TODAY);
    return [x.fresh.map(a => a.symbol), x.back, x.over];
  };

  it('is told once while it lasts', () => {
    expect(told([], ['A'])).toEqual([['A'], [], []]);
    expect(told([alert(1, 'A')], ['A'])).toEqual([[], [], []]);
    expect(told([alert(1, 'A')], [])).toEqual([[], [], [1]]);
  });

  it('is the same one when it comes back on the day it went, and new on a later day', () => {
    expect(told([alert(1, 'A', TODAY)], ['A'])).toEqual([[], [1], []]);
    expect(told([alert(1, 'A', '2026-03-09')], ['A'])).toEqual([['A'], [], []]);
    expect(told([alert(1, 'A', '2026-03-09'), alert(2, 'A')], ['A'])).toEqual([[], [], []]);
  });

  it('stays while the stock has no price to act on', () => {
    expect(told([alert(1, 'A')], [], ['A'])).toEqual([[], [], []]);
  });
});
