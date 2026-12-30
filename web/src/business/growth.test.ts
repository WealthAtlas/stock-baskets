import { describe, expect, it } from 'vitest';
import { addDays } from './days';
import {
  cash,
  change,
  history,
  parts,
  positions,
  unitsMoved,
  type Closes,
  type Event,
  type Kind,
} from './growth';

const D = Array.from({ length: 10 }, (_, i) => addDays('2026-03-02', i));

const ev = (id: number, day: number, kind: Kind, amount = 0, symbol = '', quantity = 0): Event => ({
  id,
  day: D[day],
  kind,
  amount,
  symbol,
  quantity,
  note: '',
});
/** Prices by the number of the day. */
const closes = (x: Record<string, Record<number, number>>): Closes =>
  new Map(
    Object.entries(x).map(([s, p]) => [s, new Map(Object.entries(p).map(([i, v]) => [D[+i], v]))])
  );
const at = (events: Event[], prices: Closes, day: number) => {
  const { value, units, unit_price } = history(events, prices, [D[day]])[0];
  return [value, units, unit_price];
};

const A = closes({ A: { 0: 100, 1: 110 } });
const BOUGHT = [ev(1, 0, 'money_in', 1000), ev(2, 0, 'buy', 1000, 'A', 10)];
const SPLIT = [...BOUGHT, ev(3, 1, 'split', 0, 'A', 2)];
const HALVED = closes({ A: { 0: 100, 1: 50 } }); // as traded
const OUT = [...BOUGHT, ev(3, 1, 'sell', 1100, 'A', 10), ev(4, 1, 'money_out', 1100)];

describe('the unit price', () => {
  it('follows the stock', () => {
    expect(at(BOUGHT, A, 0)).toEqual([1000, 10, 100]);
    expect(at(BOUGHT, A, 1)).toEqual([1100, 10, 110]);
  });

  it('does not take new money for growth, also when it went straight into a stock', () => {
    expect(at([...BOUGHT, ev(3, 1, 'money_in', 1100)], A, 1)).toEqual([2200, 20, 110]);
    const straight = [ev(3, 1, 'buy', 1100, 'A', 10), ev(4, 1, 'money_in', 1100)];
    expect(at([...BOUGHT, ...straight], A, 1)).toEqual([2200, 20, 110]);
  });

  it('is not changed by swapping one stock for another', () => {
    const swap = [...BOUGHT, ev(3, 1, 'sell', 1100, 'A', 10), ev(4, 1, 'buy', 1100, 'B', 22)];
    const both = closes({ A: { 0: 100, 1: 110 }, B: { 1: 50 } });
    expect(at(swap, both, 1)).toEqual([1100, 10, 110]);
    expect(positions(swap, both, D[1]).map(x => x.symbol)).toEqual(['B']);
  });

  it('sells units for withdrawn money', () => {
    const events = [...BOUGHT, ev(3, 1, 'money_in', 1100), ev(4, 1, 'money_out', 1100)];
    expect(at(events, A, 1)).toEqual([1100, 10, 110]);
    expect(Object.fromEntries(unitsMoved(events, A))).toEqual({ 1: 10, 3: 10, 4: -10 });
  });

  it('grows by a dividend', () => {
    const events = [...BOUGHT, ev(3, 1, 'dividend', 50, 'A')];
    expect(at(events, closes({ A: { 0: 100 } }), 1)).toEqual([1050, 10, 105]);
  });

  it('goes on where it was after everything was withdrawn', () => {
    expect(at(OUT, A, 2)).toEqual([0, 0, 110]);
    expect(at([...OUT, ev(5, 3, 'money_in', 220)], A, 3)).toEqual([220, 2, 110]);
    const late = [ev(5, 2, 'dividend', 55, 'A'), ev(6, 3, 'money_in', 55)];
    expect(at([...OUT, ...late], A, 3)).toEqual([110, 1, 110]); // that dividend is not lost
  });
});

describe('a split', () => {
  it('is not a crash', () => {
    expect(history(SPLIT, HALVED, D.slice(0, 2)).map(p => p.unit_price)).toEqual([100, 100]);
    expect(positions(SPLIT, HALVED, D[1])).toEqual([
      { symbol: 'A', quantity: 20, cost: 1000, value: 1000, growth: 0, price_day: D[1] },
    ]);
    expect(positions(SPLIT, HALVED, D[0])[0].value).toBe(1000); // the day before: 10 held at 100
  });

  it('divides a price from before it until there is a new one', () => {
    const events = [...BOUGHT, ev(3, 2, 'split', 0, 'A', 2)];
    const prices = closes({ A: { 0: 100, 4: 55 } });
    expect(history(events, prices, D.slice(0, 5)).map(p => p.value)).toEqual([
      1000, 1000, 1000, 1000, 1100,
    ]);
    // bought after it, at a price from before
    const late = [ev(4, 3, 'money_in', 500), ev(5, 3, 'buy', 500, 'A', 10)];
    expect(at([...events, ...late], prices, 3)[0]).toBe(1500);
  });

  it('changes nothing after the sale, and nothing of other stocks', () => {
    const sold = [...BOUGHT, ev(3, 1, 'sell', 1000, 'A', 10), ev(4, 2, 'split', 0, 'A', 2)];
    const flat = closes({ A: { 0: 100 } });
    expect(history(sold, flat, D.slice(0, 3)).map(p => p.unit_price)).toEqual([100, 100, 100]);
    const both = [...SPLIT, ev(4, 0, 'money_in', 100), ev(5, 0, 'buy', 100, 'B', 1)];
    expect(at(both, closes({ A: { 0: 100, 1: 50 }, B: { 0: 100 } }), 1)[0]).toBe(1100);
  });

  it('comes before the trades of its day', () => {
    const events = [...BOUGHT, ev(3, 1, 'sell', 250, 'A', 5), ev(4, 1, 'split', 0, 'A', 2)];
    expect(positions(events, HALVED, D[1])[0]).toMatchObject({ quantity: 15, cost: 750 });
  });
});

describe('what is held', () => {
  it('uses the last close on a holiday and says which', () => {
    expect(at(BOUGHT, A, 5)[0]).toBe(1100);
    expect(positions(BOUGHT, A, D[5])[0]).toMatchObject({ value: 1100, price_day: D[1] });
    expect(positions(BOUGHT, A, addDays(D[0], -1))).toEqual([]);
  });

  it('is unknown and not zero without a close', () => {
    expect(at(BOUGHT, new Map(), 1)).toEqual([null, 10, null]);
    expect(positions(BOUGHT, new Map(), D[1])).toEqual([
      { symbol: 'A', quantity: 10, cost: 1000, value: null, growth: null, price_day: null },
    ]);
    const late = closes({ A: { 1: 110 } }); // nothing before the first close either
    expect(history(BOUGHT, late, D.slice(0, 2)).map(p => p.value)).toEqual([null, 1100]);
  });

  it('has unknown units once money moved at an unknown value, until everything is out', () => {
    const late = closes({ A: { 2: 110 } });
    const events = [...BOUGHT, ev(3, 1, 'money_in', 500)];
    expect(at(events, late, 2)).toEqual([1600, null, null]);
    expect(Object.fromEntries(unitsMoved(events, late))).toEqual({ 1: 10, 3: null });
    const gone = [...events, ev(4, 2, 'sell', 1000, 'A', 10), ev(5, 2, 'money_out', 1500)];
    expect(at([...gone, ev(6, 3, 'money_in', 200)], new Map(), 3)).toEqual([200, 2, 100]);
  });

  it('costs the average of what is left', () => {
    const events = [
      ...BOUGHT,
      ev(3, 1, 'money_in', 1400),
      ev(4, 1, 'buy', 1400, 'A', 10),
      ev(5, 1, 'sell', 550, 'A', 5),
    ];
    const [p] = positions(events, A, D[1]);
    expect(p).toMatchObject({ quantity: 15, cost: 1800, value: 1650 });
    expect(p.growth).toBeCloseTo(1650 / 1800 - 1, 12);
    expect(cash(events)).toBe(550);
  });

  it('does not count a rounding rest', () => {
    const thirds = [0, 1, 2].map(i => ev(3 + i, 1, 'sell', 33, 'A', 1 / 3));
    const events = [ev(1, 0, 'money_in', 100), ev(2, 0, 'buy', 100, 'A', 1), ...thirds];
    expect(positions(events, A, D[1])).toEqual([]);
  });
});

describe('what each asset did', () => {
  it('adds up to the growth', () => {
    const prices = closes({ A: { 0: 100, 1: 110, 3: 99 }, B: { 1: 50, 2: 60, 3: 45 } });
    const events = [
      ...BOUGHT,
      ev(3, 1, 'money_in', 1100),
      ev(4, 1, 'buy', 1000, 'B', 20),
      ev(5, 2, 'dividend', 30, 'A'),
      ev(6, 2, 'sell', 610, 'B', 10),
      ev(7, 2, 'money_out', 400),
      ev(8, 3, 'sell', 440, 'B', 10),
    ];
    const [value, , price] = at(events, prices, 3);
    const found = parts(events, prices, D[3]);
    // A: 990 + 30 - 1000. B: 610 + 440 - 1000
    expect(found.map(p => [p.symbol, p.gain])).toEqual([
      ['A', 20],
      ['B', 50],
    ]);
    expect(value).toBe(1000 + 1100 - 400 + 20 + 50);
    expect(found[0].points! + found[1].points!).toBeCloseTo(price! - 100, 9);
    // A by hand: +100 on 10 units, +30 on 20, then 1100 -> 990 on the units left after 400 came out at 2440 / 20
    expect(found[0].points).toBeCloseTo(10 + 30 / 20 - 110 / (20 - 400 / 122), 9);
  });

  it('is nothing for a split', () => {
    expect(parts(SPLIT, HALVED, D[1])).toEqual([{ symbol: 'A', gain: 0, points: 0 }]);
  });

  it('is unknown without a price', () => {
    const both = [...BOUGHT, ev(3, 0, 'money_in', 100), ev(4, 0, 'buy', 100, 'B', 1)];
    const [a, b] = parts(both, A, D[1]);
    expect(a.gain).toBe(100);
    expect(a.points).toBeCloseTo(100 / 11, 9);
    expect(b).toEqual({ symbol: 'B', gain: null, points: null });
    // money moved while B had no price: from then on nobody knows the units, but the gain in money is known
    const later = closes({ A: { 0: 100, 1: 110 }, B: { 2: 130 } });
    expect(parts([...both, ev(5, 1, 'money_in', 50)], later, D[2])).toEqual([
      { symbol: 'A', gain: 100, points: null },
      { symbol: 'B', gain: 30, points: null },
    ]);
  });

  it('counts a dividend after everything was withdrawn as a gain but no growth', () => {
    const events = [...OUT, ev(5, 2, 'dividend', 55, 'A')];
    expect(parts(events, A, D[3])).toEqual([{ symbol: 'A', gain: 155, points: 10 }]);
  });
});

it('compares an index from its last close before the start', () => {
  const index = closes({ I: { 0: 200, 3: 220, 4: 100 } }).get('I')!;
  expect(change(index, D[2], D[3])).toBeCloseTo(0.1, 12);
  expect(change(index, D[0], D[2])).toBe(0);
  expect(change(index, addDays(D[0], -1), D[3])).toBeNull();
  expect(change(new Map(), D[0], D[3])).toBeNull();
});
