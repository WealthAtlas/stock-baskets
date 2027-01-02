import { describe, expect, it } from 'vitest';
import { addDays } from './days';
import type { Closes, Event, Kind } from './growth';
import {
  assets,
  chart,
  contributions,
  jumps,
  moneyLines,
  slices,
  stockChart,
  summary,
  track,
  irr,
  yearly,
} from './overview';

const [MON, TUE, WED] = ['2026-03-02', '2026-03-03', '2026-03-04'];
const ev = (id: number, day: string, kind: Kind, amount = 0, symbol = '', quantity = 0): Event => ({
  id,
  day,
  kind,
  amount,
  symbol,
  quantity,
  note: '',
});
const closes = (x: Record<string, Record<string, number>>): Closes =>
  new Map(Object.entries(x).map(([s, p]) => [s, new Map(Object.entries(p))]));

const EVENTS = [
  ev(1, MON, 'money_in', 1000),
  ev(2, MON, 'buy', 600, 'A', 6),
  ev(3, MON, 'buy', 200, 'B', 2),
];
const CLOSES = closes({ A: { [MON]: 100, [WED]: 150 }, B: { [MON]: 100 } });
const ONLY_A = closes({ A: { [MON]: 100, [WED]: 150 } });
const INDEX = closes({ I: { [MON]: 50, [TUE]: 51, [WED]: 55 } });

describe('the head of a basket', () => {
  it('shows the growth next to the index', () => {
    const s = summary(EVENTS, CLOSES, INDEX, WED);
    // as_of: the oldest price behind it
    expect(s).toMatchObject({ value: 1300, units: 10, since: MON, as_of: MON });
    expect(s.growth).toBeCloseTo(30, 9);
    expect(s.index_growth.I.growth).toBeCloseTo(10, 9);
    expect(s.index_growth.I.ahead).toBeCloseTo(20, 9);
  });

  it('is unknown when a price is missing', () => {
    const s = summary(EVENTS, ONLY_A, closes({ I: {} }), WED);
    expect(s).toMatchObject({ value: null, growth: null, gain: null, as_of: null });
    expect(s.index_growth).toEqual({ I: { growth: null, ahead: null } });
    const { rows, cash } = assets(EVENTS, ONLY_A, WED);
    expect([...rows.map(r => r.share), cash.share]).toEqual([null, null, null]);
  });

  it('is empty before the first event', () => {
    expect(summary([], new Map(), INDEX, WED)).toMatchObject({ growth: null, unit_price: null });
    expect(chart([], new Map(), INDEX, WED)).toEqual([]);
    expect(assets([], new Map(), WED)).toEqual({ rows: [], cash: { value: 0, share: null } });
  });

  it('keeps capital and cash apart', () => {
    const s = summary([...EVENTS, ev(4, TUE, 'money_out', 150)], CLOSES, INDEX, WED);
    expect(s).toMatchObject({ capital: 850, cash: 50, gain: 300 });
  });
});

describe('the assets', () => {
  it('have shares that add up, the largest first', () => {
    const { rows, cash } = assets(EVENTS, CLOSES, WED);
    expect(rows.map(r => r.symbol)).toEqual(['A', 'B']);
    expect(cash.value).toBe(200);
    expect(rows[0].share! + rows[1].share! + cash.share!).toBeCloseTo(100, 9);
  });

  it('did what adds up to the growth, with what was sold', () => {
    const events = [...EVENTS, ev(4, TUE, 'sell', 190, 'B', 2)];
    const rows = contributions(events, CLOSES, WED);
    expect(rows.map(r => [r.symbol, r.gain, r.held])).toEqual([
      ['A', 300, true],
      ['B', -10, false],
    ]);
    const { growth } = summary(events, CLOSES, INDEX, WED);
    expect(rows[0].points! + rows[1].points!).toBeCloseTo(growth!, 9);
    const unknown = contributions(EVENTS, closes({ B: { [MON]: 100 } }), WED);
    expect(unknown.map(r => [r.symbol, r.gain])).toEqual([
      ['B', 0],
      ['A', null],
    ]);
  });

  it('make a pie that adds up, and none from unknown values', () => {
    expect(
      slices([
        ['A', 30],
        ['B', 50],
        ['A', 20],
        ['Cash', 0],
      ])
    ).toEqual([
      { name: 'A', value: 50, share: 50 },
      { name: 'B', value: 50, share: 50 },
    ]);
    const ten = Array.from({ length: 10 }, (_, i) => [String(i + 1), i + 1] as const);
    const many = slices(ten, 4)!;
    expect(many.map(x => x.name)).toEqual(['10', '9', '8', '7 others']);
    expect(many.reduce((a, x) => a + x.share, 0)).toBeCloseTo(100, 9);
    expect(
      slices([
        ['A', 30],
        ['B', null],
      ])
    ).toBeNull();
    expect(slices([['Cash', 0]])).toEqual([]);
  });

  it('are over time as they were, in the shares of today', () => {
    const events = [
      ev(1, MON, 'money_in', 1000),
      ev(2, TUE, 'buy', 600, 'A', 6),
      ev(3, WED, 'split', 0, 'A', 2),
      ev(4, WED, 'sell', 330, 'A', 6),
    ];
    const of = (prices: Record<string, number>, today = WED) =>
      stockChart(events, closes({ A: prices }), 'A', today);
    // the split is no fall; nothing is held on Monday, and half is sold on Wednesday
    expect(of({ [MON]: 90, [TUE]: 110, [WED]: 55 }).map(r => [r.price, r.cost, r.value])).toEqual([
      [45, null, null],
      [55, 600, 660],
      [55, 300, 330],
    ]);
    const late = of({ [MON]: 90, [TUE]: 110 });
    expect(late[late.length - 1]).toEqual({ day: WED, price: 55, cost: 300, value: 330 });
    expect(of({ [TUE]: 110, [WED]: 55 }, TUE).map(r => r.price)).toEqual([110]);
    expect(stockChart(events, new Map(), 'A', WED)).toEqual([]);
  });
});

it('notices a split that nobody recorded', () => {
  const halved = closes({ A: { [MON]: 100, [TUE]: 51, [WED]: 52 } });
  const [j, ...more] = jumps(EVENTS, halved);
  expect([j.symbol, j.day, more]).toEqual(['A', TUE, []]);
  expect(j.change).toBeCloseTo(-49, 9);
  expect(jumps([...EVENTS, ev(4, TUE, 'split', 0, 'A', 2)], halved)).toEqual([]);
  expect(jumps(EVENTS, closes({ A: { [MON]: 10, [TUE]: 20 } }))).toHaveLength(1);
  expect(jumps([...EVENTS, ev(4, MON, 'sell', 600, 'A', 6)], halved)).toEqual([]); // not held any more
  expect(jumps(EVENTS, closes({ A: { [MON]: 100, [TUE]: 65, [WED]: 100 } }))).toEqual([]);
});

it('has units that are not final before the day is over', () => {
  expect([...moneyLines(EVENTS, CLOSES, MON)]).toEqual([[1, { units: 10, final: false }]]);
  expect(moneyLines(EVENTS, CLOSES, TUE).get(1)?.final).toBe(true);
});

describe('the chart', () => {
  it('starts both lines at 100', () => {
    const points = chart(EVENTS, CLOSES, INDEX, WED);
    expect(points).toHaveLength(3);
    const start = { day: MON, basket: 100, indexes: { I: 100 }, value: 1000, capital: 1000 };
    expect(points[0]).toEqual(start);
    expect(points[2].basket).toBeCloseTo(130, 9);
    expect(points[2].indexes.I).toBeCloseTo(110, 9);
  });

  it('has the days of every index, and without one those of the prices', () => {
    const two = closes({ I: { [MON]: 50, [WED]: 55 }, J: { [TUE]: 10 } });
    const points = chart(EVENTS, CLOSES, two, WED);
    expect(points.map(p => p.day)).toEqual([MON, TUE, WED]);
    // J has no price at the start, so its growth is unknown
    expect(points.map(p => p.indexes.J)).toEqual([null, null, null]);
    const prices = closes({ A: { [MON]: 100, [TUE]: 110 }, B: { [MON]: 100 } });
    const alone = chart(EVENTS, prices, new Map(), WED);
    expect(alone.map(p => [p.day, p.indexes])).toEqual([
      [MON, {}],
      [TUE, {}],
      [WED, {}],
    ]);
  });

  it('follows the capital', () => {
    const points = chart([...EVENTS, ev(4, WED, 'money_out', 150)], CLOSES, INDEX, WED);
    expect(points.map(p => [p.value, p.capital])).toEqual([
      [1000, 1000],
      [1000, 1000],
      [1150, 850],
    ]);
  });
});

it('says how it did lately against the index, and the worst fall', () => {
  const row = (day: string, basket: number | null, i: number | null) => ({
    day,
    basket,
    indexes: { I: i },
    value: null,
    capital: 0,
  });
  const rows = [
    row(addDays(WED, -40), 99, 100),
    row(addDays(WED, -31), 120, 80),
    row(addDays(WED, -20), 90, 88),
    row(WED, 108, 96),
  ];
  const [mine, index] = track(rows, ['I']);
  expect(mine.growth[0]).toBeCloseTo(-10, 9); // from the last close 30 days ago or before
  expect(mine.growth[1]).toBeNull(); // there were no 90 days
  expect(mine.growth[2]).toBeCloseTo(8, 9);
  expect(mine.worst_fall).toBeCloseTo(-25, 9);
  expect(index.worst_fall).toBeCloseTo(-20, 9);
  expect(index.ahead[0]).toBeCloseTo(-30, 9);
  expect(index.ahead[1]).toBeNull();
  expect(index.ahead[2]).toBeCloseTo(12, 9);
  const gap = [rows[0], row(addDays(WED, -31), null, 80), rows[3]];
  expect(track(gap, [])[0]).toMatchObject({
    worst_fall: null,
    growth: [null, null, expect.any(Number)],
  });
  expect(track([], ['I'])).toEqual([]);
});

describe('the return of a year', () => {
  const [START_DAY, LATER, END] = ['2025-01-01', '2025-10-20', '2026-01-01']; // 365 and 73 days before the end

  it('goes by when the money came and went', () => {
    const flows = [
      { day: START_DAY, amount: 1000 },
      { day: LATER, amount: 500 },
    ];
    expect(irr(flows, 1000 * 1.3 + 500 * 1.3 ** 0.2, END)).toBeCloseTo(0.3, 9);
    flows[1].amount = -500;
    expect(irr(flows, 1000 * 0.8 - 500 * 0.8 ** 0.2, END)).toBeCloseTo(-0.2, 9);
    expect(irr(flows.slice(0, 1), 0, END)).toBeNull(); // all lost
  });

  it('gives an index the same money on the same days', () => {
    const events = [ev(1, START_DAY, 'money_in', 1000), ev(2, LATER, 'money_in', 1000)];
    // money that came after the rise has none of it
    const index = closes({ I: { [START_DAY]: 100, [LATER]: 150, [END]: 150 } });
    const x = yearly(events, new Map(), index, END);
    expect(x['']).toBeCloseTo(0, 6); // all in cash
    const rate = x.I! / 100;
    expect(1000 * (1 + rate) + 1000 * (1 + rate) ** 0.2).toBeCloseTo(2500, 6);
  });

  it('is unknown too early, without a price or without capital', () => {
    const events = [ev(1, START_DAY, 'money_in', 1000), ev(2, START_DAY, 'buy', 600, 'A', 6)];
    const a = closes({ A: { [START_DAY]: 100 } });
    const at = (day: string) => yearly(events, a, closes({ I: {} }), day);
    expect(at('2025-06-29')['']).toBeNull(); // 179 days
    expect(at('2025-06-30')).toEqual({ '': expect.closeTo(0, 6), I: null });
    expect(yearly(events, new Map(), new Map(), END)).toEqual({ '': null });
    expect(yearly([], new Map(), new Map(), END)).toEqual({ '': null });
  });
});
