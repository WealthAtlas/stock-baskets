import { describe, expect, it } from 'vitest';
import { addDays } from './days';
import {
  correlation,
  lost,
  measures,
  percentile,
  pick,
  priceLevels,
  returns,
  score,
  sectorMedians,
  shortlist,
  stuck,
  type Candidate,
  type Figures,
  type Row,
} from './ranking';

const DAYS = Array.from({ length: 300 }, (_, i) => addDays('2026-03-05', i));

/** A price that goes up a little each day, with a swing every `beat` days: stocks with another beat move apart. */
function closes(beat = 2): Map<string, number> {
  let x = 100;
  return new Map(DAYS.map((d, i) => [d, (x *= 1.001 + (i % beat < beat / 2 ? 0.01 : -0.01))]));
}
const flat = (x: number) => new Map(DAYS.map(d => [d, x]));

const stock = (symbol: string, beat = 2, more: Figures = {}, turnover = 1e9): Candidate => ({
  symbol,
  figures: {
    ...{ name: symbol, sector: symbol, price: 10, pe: 20, pb: 2, ev_to_ebitda: 10, cash_yield: 5 },
    ...{ roe: 15, operating_margin: 10, debt_to_equity: 50 },
    ...{ sales_growth_quarter: 10, profit_growth_quarter: 10 },
    ...more,
  },
  closes: closes(beat),
  turnover,
  min_turnover: 1e6,
});

const NONE = new Set<string>();
const ofAll = (some: Candidate[]) => new Map(some.map(c => [c.symbol, returns(c.closes)]));
const bySymbol = (rows: Row[]) => Object.fromEntries(rows.map(r => [r.symbol, r]));
const holding = (held: Record<string, string>, stocks: number) => ({
  held: new Map(Object.entries(held)),
  stocks,
});

function run(some: Candidate[], held: Record<string, string> = {}, stocks = 5) {
  const rows = score(some, new Set(Object.keys(held)), NONE);
  pick(
    rows.filter(r => !r.held),
    holding(held, stocks),
    ofAll(some),
    new Map()
  );
  return bySymbol(rows);
}

it('knows percentiles', () => {
  expect([1, 2, 3].map(x => percentile(x, [1, 2, 3]))).toEqual([0, 50, 100]);
  expect(percentile(2, [1, 2, 2, 3])).toBe(50);
  expect(percentile(5, [5])).toBe(50);
});

describe('the measures', () => {
  it('take a loss for the worst value and not for unknown', () => {
    const of = (more: Figures) => measures(stock('A', 2, more));
    expect(of({ pe: null, earnings_per_share: -3 }).earnings_yield).toBe(0);
    expect(of({ pe: null, earnings_per_share: null }).earnings_yield).toBeNull();
    expect(of({ pe: 20 }).earnings_yield).toBe(5);
    expect(of({ pb: -4 }).book_yield).toBe(0);
  });

  it('leave the last month out of the trend', () => {
    const late = flat(100);
    for (const d of DAYS.slice(-10)) late.set(d, 200);
    const m = measures({ ...stock('A'), closes: late });
    expect([m.return_12m, m.return_6m]).toEqual([0, 0]);
    expect(m.above_200d).toBeCloseTo((200 / 105 - 1) * 100, 9);
  });

  it("say where the price has been in today's money", () => {
    const x = priceLevels({ ...stock('A', 2, { price: 5 }), closes: flat(500) });
    expect([x.average_200d, x.low_52w, x.high_3m]).toEqual([5, 5, 5]);
    expect(priceLevels({ ...stock('A', 2, { price: null }), closes: flat(500) })).toEqual({});
  });

  it('have a median of a sector that leaves losses out of a multiple', () => {
    const some = Array.from({ length: 9 }, (_, i) =>
      measures(stock('A', 2, { pe: 10 + i, roe: i }))
    );
    const loss = measures(stock('L', 2, { pe: null, earnings_per_share: -1, roe: null }));
    const found = sectorMedians([...some, loss]);
    expect(found.pe).toBeCloseTo(14, 9);
    expect(found.roe).toBe(4);
    expect(sectorMedians([...some.slice(0, 7), loss])).not.toHaveProperty('pe'); // 7 are too few
  });
});

describe('what a source stopped giving', () => {
  const weights = { value: 1, quality: 1, growth: 0, trend: 1 };
  const rows = (n: number, more: (i: number) => Figures = () => ({}), from = 0) =>
    score(
      Array.from({ length: n }, (_, i) => stock(`S${i + from}`, 2, more(i))),
      NONE,
      NONE
    );
  const none = { figures: [], needed: [] };

  it('is a figure that at least half of the same companies lost', () => {
    const lacks = (n: number) => rows(6, i => (i < n ? { roe: null } : {}));
    expect(lost(rows(6), lacks(2), weights)).toEqual(none);
    expect(lost(rows(6), lacks(3), weights)).toEqual({ figures: ['return on equity'], needed: [] });
  });

  it('is not one that they never had, that others lack, or that a few lost', () => {
    const bank = () => ({ ev_to_ebitda: null });
    expect(lost(rows(6, bank), rows(6, bank), weights)).toEqual(none);
    expect(lost(rows(6), rows(6, bank, 6), weights)).toEqual(none);
    expect(lost(rows(4), rows(4, bank), weights)).toEqual(none);
  });

  it('stops a scan when a score that counts or the price is gone', () => {
    const growth = () => ({ sales_growth_quarter: null, profit_growth_quarter: null });
    expect(lost(rows(6), rows(6, growth), weights).needed).toEqual([]);
    expect(lost(rows(6), rows(6, growth), { ...weights, growth: 1 }).needed).toEqual([
      'growth score',
    ]);
    const priceless = () => ({ price: null });
    expect(lost(rows(6), rows(6, priceless), weights)).toEqual({
      figures: ['price'],
      needed: ['price'],
    });
  });
});

describe('the scores', () => {
  it('put the better stock first, and debt counts against', () => {
    const rows = score(
      [
        stock('BAD', 2, { pe: 40, roe: 5, debt_to_equity: 200 }),
        stock('GOOD', 6, { pe: 10, roe: 30, debt_to_equity: 10 }),
      ],
      NONE,
      NONE
    );
    expect(rows.map(r => r.symbol)).toEqual(['GOOD', 'BAD']);
    expect(rows[0].scores.value).toBeCloseTo((100 + 50 * 3) / 4, 9);
    expect(rows[0].scores.quality).toBeCloseTo((100 + 50 + 100) / 3, 9);
  });

  it('compare a stock with its own sector', () => {
    const eight = (name: string, sector: string, beat: number, pe: number) =>
      Array.from({ length: 8 }, (_, i) =>
        stock(`${name}${i}`, beat + 2 * i, { sector, pe: pe + i })
      );
    const by = run([...eight('B', 'Banks', 2, 5), ...eight('T', 'Tech', 3, 40)]);
    expect(by.T0.scores.value).toBe(by.B0.scores.value); // each the cheapest of its own
  });

  it('count as the strategy says', () => {
    const cheap = stock('CHEAP', 2, { pe: 5, roe: 5 });
    const strong = stock('STRONG', 6, { pe: 50, roe: 50 });
    const first = (weights: object) => score([cheap, strong], NONE, NONE, weights)[0].symbol;
    expect(first({ value: 3 })).toBe('CHEAP');
    expect(first({ quality: 3 })).toBe('STRONG');
    expect(first({ value: 1, quality: 3 })).toBe('STRONG');
    const gaps = stock('GAPS', 10, { sales_growth_quarter: null, profit_growth_quarter: null });
    const rows = bySymbol(score([cheap, strong, gaps], NONE, NONE, { value: 1, growth: 0 }));
    expect(rows.GAPS.score).not.toBeNull(); // what doesn't count may be unknown
  });

  it('leave out what can not be judged, with the reason', () => {
    const by = run([
      stock('OK'),
      { ...stock('YOUNG'), closes: new Map([...closes()].slice(-100)) },
      { ...stock('NEW', 14), closes: new Map([...closes(14)].slice(-130)) },
      stock('THIN', 2, {}, 1e5),
      stock('NOPRICE', 2, { price: null }),
      stock('GAPS', 10, { sales_growth_quarter: null, profit_growth_quarter: null }),
    ]);
    expect(Object.fromEntries(Object.entries(by).map(([s, r]) => [s, r.why_not]))).toEqual({
      OK: '',
      YOUNG: 'Less than half a year of prices',
      NEW: '',
      THIN: 'Too little traded',
      NOPRICE: 'No price',
      GAPS: 'Too few figures for growth',
    });
    expect(by.GAPS.score).toBeNull();
  });
});

describe('the picks', () => {
  it('have no twin of what is held or picked', () => {
    const some = [stock('HELD', 2, { sector: 'X' }), stock('TWIN'), stock('OTHER', 6)];
    const by = run([...some, stock('OTHER2', 6)], { HELD: 'X' });
    expect([by.TWIN.why_not, by.HELD.why_not]).toEqual(['Moves with HELD', 'Held']);
    expect(by.OTHER.picked).toBe(true);
    expect(by.OTHER2.why_not).toBe('Moves with OTHER');
    expect(by.HELD.score).not.toBeNull();
    expect(by.HELD.picked).toBe(false);
  });

  it('compare moves only over enough days', () => {
    const a = returns(closes());
    expect(correlation(a, a)).toBeCloseTo(1, 9);
    expect(correlation(a, new Map([...a].slice(-50)))).toBeNull();
    expect(Math.abs(correlation(a, returns(closes(6)))!)).toBeLessThan(0.5);
  });

  it('stop at the free places', () => {
    const tech = [0, 1, 2, 3].map(i => stock(`S${i}`, 2 * i + 2, { sector: 'Tech', roe: 30 - i }));
    const many = run([...tech, stock('E', 20, { sector: 'Energy', roe: 1 })], {}, 3);
    // the plan limits sectors, in money
    expect(Object.values(many).filter(r => r.picked && r.sector === 'Tech')).toHaveLength(3);
    const two = [stock('A', 2, { roe: 20 }), stock('B', 6, { roe: 10 })];
    const by = run(two, { OLD: '' }, 2);
    expect([by.A.picked, by.B.why_not]).toEqual([true, 'Others came first']);
    expect(run([stock('A')], { OLD: '' }, 1).A.why_not).toBe('The basket has all its stocks');
  });
});

it('makes a shortlist from every angle, without what could not be picked', () => {
  const some = [0, 1, 2, 3, 4, 5].map(i =>
    stock(`S${i}`, 2 * i + 2, { sector: `X${i}`, roe: 30 - i })
  );
  const cars = [0, 1, 2, 3, 4].map(i =>
    stock(`C${i}`, 2 * i + 14, { sector: 'Cars', roe: 10 - i })
  );
  const all = [...some, ...cars, stock('OWN', 40, { roe: 99 })];
  const rows = score(all, new Set(['H']), new Set(['OWN']));
  for (const r of rows) r.angles = r.symbol.startsWith('C') ? ['growing'] : ['cheap'];
  const order = rows.map(r => r.symbol);
  const against = new Map([['S0', 'Not for this: a bank']]);
  const list = (held: Record<string, string>, no = against) =>
    shortlist(rows, holding(held, 5), ofAll(all), 6, no, {});
  const short = list({ H: 'Cars' }).map(r => r.symbol);
  const best = (letter: string, n: number) =>
    order.filter(s => s[0] === letter && s !== 'S0').slice(0, n);
  // 2 more than the places, so 3 in one sector instead of 2, with the one that is held
  expect(short.filter(s => s[0] === 'S')).toEqual(best('S', 4));
  expect(short.filter(s => s[0] === 'C')).toEqual(best('C', 2));
  expect(new Set(short.slice(0, 2).map(s => s[0]))).toEqual(new Set(['S', 'C'])); // in turns
  const why = rows.map(r => r.why_not);
  expect(bySymbol(rows).S0.why_not).toBe('Not for this: a bank');
  expect(why).toContain('Already 3 in Cars');
  expect(why).toContain('Not on the shortlist: others came first');

  for (const r of rows) r.why_not = '';
  const full = list({ H: 'Cars', I: 'Cars' }, new Map());
  expect(full.length).toBeGreaterThan(0);
  expect(full.some(r => r.sector === 'Cars')).toBe(false);
});

it('gives what rises fastest a turn, whatever its score, when the strategy uses that', () => {
  const steady = [0, 1, 2, 3, 4, 5, 6].map(i => stock(`S${i}`, 2 * i + 2, { roe: 30 - i }));
  const loss = {
    pe: null,
    earnings_per_share: -1,
    cash_yield: -5,
    roe: -40,
    operating_margin: -30,
  };
  const fast = stock('FAST', 30, { ...loss, pb: 30, sales_growth_quarter: 90 });
  const raised = stock('RAISED', 40, { ...loss, pb: 30, profit_estimate_change_90d: 25 });
  const all = [...steady, fast, raised];
  const list = (growth: number) => {
    const rows = score(all, NONE, NONE);
    for (const r of rows) r.angles = ['all'];
    const chosen = shortlist(rows, holding({}, 4), ofAll(all), 6, new Map(), { growth });
    return chosen.map(r => r.symbol);
  };
  expect(list(1)).toEqual(expect.arrayContaining(['FAST', 'RAISED']));
  expect(list(0)).not.toContain('FAST');
  expect(list(0)).not.toContain('RAISED');
});

it('drops a new stock only when every sign points down, or it hardly moves', () => {
  const down = {
    ...measures(stock('A')),
    ...{ change_6m: -20, above_50d: -5, sales_growth_quarter: -3 },
    profit_estimate_change_90d: -10,
    usual_daily_move: 2,
  };
  expect(stuck(down, false)).toContain('point down');
  expect(stuck(down, true)).toBe(''); // a reason that figures don't show yet
  for (const k of ['above_50d', 'sales_growth_quarter', 'profit_estimate_change_90d'])
    expect(stuck({ ...down, [k]: 2 }, false), k).toBe('');
  const few = { ...down, profit_estimate_change_90d: null };
  expect(stuck(few, false)).toBe(''); // no analysts is not a bad sign
  expect(stuck({ ...down, usual_daily_move: 0.5 }, true)).toContain('Hardly moves');
  expect(stuck({ ...few, usual_daily_move: null }, false)).toBe('');
});
