import { describe, expect, it } from 'vitest';
import { newCase, type Case } from './case';
import { addDays } from './days';
import { basketVolatility, decide, type Bounds, type Line, type Stock } from './plan';
import { returns } from './ranking';
import { heldSince, planOf } from './today';

const TODAY = '2026-12-29';
const BOUNDS: Bounds = {
  stocks: 5,
  max_share: 20,
  max_sector: 35,
  min_cash: 5,
  part_shares: false,
};
const GONE: Partial<Case> = {
  verdict: 'broken',
  summary: 'Lost its main customer',
  sources: ['https://a.b/c'],
};

const base = { value: null, growth: null, old: false, since: null, checked_price: null };
const caseOf = (symbol: string, more: Partial<Case>) =>
  newCase(TODAY, {
    verdict: 'stands',
    summary: 'Fine',
    share: 10,
    score: 60,
    sector: symbol,
    ...more,
  });
const held = (
  symbol: string,
  value: number | null,
  more: Partial<Case> = {},
  price: number | null = 10
): Stock => ({
  ...base,
  symbol,
  name: symbol,
  quantity: (value ?? 100) / (price ?? 10),
  value,
  price,
  since: addDays(TODAY, -30),
  case: caseOf(symbol, more),
});
const fresh = (symbol: string, more: Partial<Case> = {}, price: number | null = 10): Stock => ({
  ...base,
  symbol,
  name: symbol,
  quantity: 0,
  price,
  case: caseOf(symbol, { verdict: 'fits', ...more }),
});

function make(stocks: Stock[], cash: number, value: number | null, bounds: Partial<Bounds> = {}) {
  const limits = { ...BOUNDS, ...bounds };
  const plan = decide(stocks, cash, value, limits, TODAY);
  // what must hold for every plan
  const money = (...verdicts: string[]) =>
    plan.lines.reduce((a, x) => a + (verdicts.includes(x.verdict) ? (x.amount ?? 0) : 0), 0);
  const spent = money('buy', 'more');
  if (spent)
    expect(spent).toBeLessThanOrEqual(
      cash + money('sell', 'trim') - (value! * limits.min_cash) / 100 + 1e-6
    );
  for (const x of plan.lines.filter(x => ['sell', 'trim'].includes(x.verdict)))
    expect(x.quantity ?? 0).toBeLessThanOrEqual(stocks.find(s => s.symbol === x.symbol)!.quantity);
  const by = Object.fromEntries(plan.lines.map(x => [x.symbol, x])) as Record<string, Line>;
  return { plan, by };
}
const verdicts = (by: Record<string, Line>) =>
  Object.fromEntries(Object.entries(by).map(([s, x]) => [s, x.verdict]));

describe('buying', () => {
  it('gives an empty basket the shares that Claude gives, up to the most of the user', () => {
    const some = [fresh('A', { share: 15 }), fresh('B', { share: 8 }), fresh('C', { share: 30 })];
    const { plan, by } = make(some, 10_000, 10_000);
    expect([by.A.amount, by.B.amount, by.C.amount]).toEqual([1500, 800, 2000]);
    expect(by.A).toMatchObject({ share_now: 0, share_after: 15, quantity: 150 });
    expect(plan).toMatchObject({ at_risk: 0, no_sell_price: [] });
  });

  it('is of whole shares unless the broker sells parts', () => {
    const dear = [fresh('DEAR', { share: 20 }, 1083.36)];
    expect(make(dear, 100, 100).by.DEAR).toMatchObject({
      verdict: 'wait',
      reason: 'Its share of the basket buys no whole share',
    });
    const { DEAR } = make(dear, 100, 100, { part_shares: true }).by;
    expect(DEAR.verdict).toBe('buy');
    expect(DEAR.amount).toBeGreaterThan(19.9);
    expect(DEAR.amount).toBeLessThanOrEqual(20);
  });

  it('waits for its price, its news and its place', () => {
    const said = (more: Partial<Case> = {}) => {
      const x = make([fresh('A', more)], 10_000, 10_000).by.A;
      if (x.verdict !== 'buy') expect(x.amount).toBeNull();
      return `${x.verdict}: ${x.reason}`;
    };
    expect(said()).toMatch(/^buy/);
    expect(said({ buy_at: 10 })).toMatch(/^buy/);
    expect(said({ buy_at: 9.9 })).toBe('wait: Over the price to buy at');
    const results = 'Results on Friday';
    expect(said({ verdict: 'wait', summary: results })).toBe(`wait: ${results}`);
    expect(said({ sell_below: 10 })).toMatch(/^wait/);
    expect(said({ review: TODAY })).toMatch(/^look/);
    expect(said({ verdict: 'wait', buy_at: 10 })).toMatch(/^look/); // what was waited for has come
    expect(said({ share: null })).toMatch(/^wait/);
    expect(said({ error: 'limit reached' })).toMatch(/^wait/);
    expect(said({ verdict: 'skip', summary: 'Fraud' })).toBe('skip: Fraud');
    expect(said({ share: 0 })).toMatch(/^skip/);
  });

  it('needs a place, which a sale frees with its money', () => {
    const full = [held('OLD', 1000), fresh('A', { share: 5 }), fresh('B', { share: 9 })];
    const { by } = make(full, 9000, 10_000, { stocks: 2 });
    expect(by.B.verdict).toBe('buy');
    expect(by.A.reason).toBe('The basket has all its stocks');
    const swap = [held('OLD', 1000, GONE), fresh('A')];
    const wide = { stocks: 1, max_share: 50, max_sector: 50 };
    expect(make(swap, 0, 1000, wide).by.A.amount).toBe(100);
  });

  it('is of more only when nothing speaks against it', () => {
    const verdict = (more: Partial<Case>, cash = 9000) =>
      make([held('A', 1000, more)], cash, 10_000).by.A.verdict;
    expect(verdict({ share: 15 })).toBe('more');
    expect(verdict({ share: 10 })).toBe('hold');
    expect(verdict({ share: 11 })).toBe('hold'); // too small a trade
    expect(verdict({ share: 12 })).toBe('more');
    expect(verdict({ share: 15, buy_at: 9 })).toBe('hold');
    expect(verdict({ share: 15, verdict: 'unclear' })).toBe('look');
    expect(verdict({ share: 15 }, 500)).toBe('hold'); // that cash is to be kept
  });
});

describe('a check before buying', () => {
  const daysAgo = (n: number) => ({ day: addDays(TODAY, -n) });

  it('has to be of the last 14 days, and takes nothing from the others until then', () => {
    const one = (n: number, more: Partial<Case> = {}) =>
      make([fresh('A', { ...daysAgo(n), ...more })], 10_000, 10_000).by.A;
    expect(one(14).verdict).toBe('buy');
    expect(one(15)).toMatchObject({ verdict: 'look', amount: null, causes: [] });
    expect(one(15).reason).toContain('14 Dec 2026');
    expect(one(15, { buy_at: 10 }).causes).toHaveLength(1); // its price has come
    expect(one(15, { buy_at: 9 }).verdict).toBe('wait');
    const held15 = make([held('A', 1000, { share: 15, ...daysAgo(15) })], 9000, 10_000).by.A;
    expect(held15).toMatchObject({ verdict: 'look', amount: null, share_after: 10 });
    const old = fresh('OLD', { share: 20, ...daysAgo(15) });
    const { by } = make([old, fresh('NEW', { share: 10 })], 1500, 10_000);
    expect(by.NEW.amount).toBe(1000);
    expect(by.OLD).toMatchObject({ verdict: 'wait', reason: 'Too little cash for it now' });
  });

  it('comes before buying more of what only fell', () => {
    const at = (checked_price: number | null, share: number) =>
      make([{ ...held('A', 700, { share }), checked_price }], 9300, 10_000).by.A;
    expect(at(10, 10).verdict).toBe('more'); // it was under its share at the check too
    expect(at(11, 10).verdict).toBe('more');
    expect(at(11.5, 10)).toMatchObject({ verdict: 'look', amount: null, causes: [] });
    expect(at(11.5, 15).verdict).toBe('more');
    expect(at(9, 10).verdict).toBe('more');
    expect(at(null, 10).verdict).toBe('more');
  });
});

describe('selling', () => {
  it('is said only for a broken reason with a source; the rest is to look at', () => {
    const { plan, by } = make(
      [
        held('SOLD', 1000, GONE),
        held('CLAIM', 1000, { ...GONE, sources: ['heard it'] }),
        held('ODD', 1000, { verdict: 'unclear' }),
        held('NONE', 1000, { share: 0, share_why: 'A is better' }),
        { ...held('NEW', 1000), case: null },
        held('FELL', 1000, { sell_below: 10 }),
        held('ROSE', 1000, { sell_above: 10 }),
        held('DUE', 1000, { review: TODAY }),
        held('FINE', 1000, { sell_below: 9, sell_above: 11, review: addDays(TODAY, 1) }),
      ],
      1000,
      10_000
    );
    const look = 'look';
    expect(verdicts(by)).toEqual({
      SOLD: 'sell',
      FINE: 'hold',
      ...{ CLAIM: look, ODD: look, NONE: look, NEW: look, FELL: look, ROSE: look, DUE: look },
    });
    expect(by.SOLD).toMatchObject({ quantity: 100, amount: 1000, share_after: 0 });
    expect(by.CLAIM.reason).toContain('without a source');
    expect(by.FELL.causes).toEqual([['sell_below', 'It is under its sell price']]);
    expect(by.NEW.causes).toEqual([]); // nothing happened, so it is no alert
    expect(plan.lines[0].symbol).toBe('SOLD');
    expect(by.FINE.days).toBe(30);
  });

  it('trims what is over a limit, and a winner under it runs on', () => {
    const { by } = make([held('BIG', 3000), held('WINNER', 1900), held('C', 1000)], 4100, 10_000);
    expect(verdicts(by)).toEqual({ BIG: 'trim', WINNER: 'hold', C: 'hold' });
    expect(by.BIG.share_after).toBeCloseTo(20, 9);
    const car = (symbol: string, share: number) => held(symbol, 1500, { sector: 'Cars', share });
    const cars = make([car('GOOD', 12), car('BAD', 5), car('MID', 8)], 5500, 10_000).by;
    expect(verdicts(cars)).toEqual({ GOOD: 'hold', BAD: 'trim', MID: 'hold' }); // the least wanted first
    const left = cars.GOOD.share_after! + cars.BAD.share_after! + cars.MID.share_after!;
    expect(left).toBeCloseTo(35, 9);
  });

  it('never sells all in a trim', () => {
    const { PART } = make([held('PART', 83, {}, 1083.36)], 17, 100).by; // part shares are held
    expect(PART.verdict).toBe('trim');
    expect(PART.share_after).toBeCloseTo(20, 1);
    const { ONE } = make([held('ONE', 60, {}, 60)], 40, 100).by;
    expect(ONE).toMatchObject({ verdict: 'look', quantity: null });
    expect(ONE.reason).toContain('one share');
    const { TWO } = make([held('TWO', 60, {}, 30)], 40, 100).by;
    expect(TWO).toMatchObject({ verdict: 'trim', quantity: 1 });
  });
});

describe('what is unknown', () => {
  it('sets off nothing: a missing or old price', () => {
    const { LOST } = make([held('LOST', null, { sell_below: 50 }, null)], 0, null).by;
    expect(LOST).toMatchObject({ verdict: 'look', reason: 'It has no price', at_risk: null });
    const old = { ...held('OLD', 1000, { sell_below: 50 }), old: true };
    const { OLD } = make([old], 0, 1000, { max_share: 100, max_sector: 100 }).by;
    expect(OLD).toMatchObject({ reason: 'Its price is old', to_sell_price: null });
    expect(make([{ ...fresh('NEW'), old: true }], 1000, 1000).by.NEW.verdict).toBe('wait');
  });

  it('leaves verdicts and no amounts when it is the value of the basket', () => {
    const some = [held('LOST', null, {}, null), held('BIG', 9000), held('GONE', 100, GONE)];
    const { plan, by } = make([...some, fresh('A')], 5000, null);
    expect(verdicts(by)).toEqual({ GONE: 'sell', LOST: 'look', BIG: 'hold', A: 'wait' });
    for (const x of plan.lines)
      expect([x.amount, x.quantity, x.share_now]).toEqual([null, null, null]);
    expect(by.A.reason).toContain('unknown');
    expect(plan.at_risk).toBeNull();
    expect(make([fresh('A')], 0, 0).by.A.reason).toContain('no money');
  });

  it('is not at risk of 0', () => {
    const { plan, by } = make([held('A', 2000, { sell_below: 9 }), held('B', 1000)], 7000, 10_000);
    expect(by.A.to_sell_price).toBeCloseTo(-10, 9);
    expect(by.A.at_risk).toBeCloseTo(200, 9);
    expect(plan.at_risk).toBeCloseTo(2, 9);
    expect(plan.no_sell_price).toEqual(['B']);
    expect(make([held('B', 1000)], 9000, 10_000).plan.at_risk).toBeNull();
    const fell = make(
      [held('A', 2000, { sell_below: 9 }), held('F', 1000, { sell_below: 10 })],
      7000,
      10_000
    );
    expect(fell.by.F.at_risk).toBeNull();
    expect(fell.plan).toMatchObject({ no_sell_price: [], past_sell_price: ['F'] });
    expect(fell.plan.at_risk).toBeCloseTo(2, 9);
  });
});

describe('a basket as it is saved', () => {
  const ev = (id: number, day: string, kind: 'money_in' | 'buy' | 'sell', amount = 0) => ({
    id,
    day,
    kind,
    amount,
    symbol: kind === 'money_in' ? '' : 'A',
    quantity: kind === 'money_in' ? 0 : 10,
    note: '',
  });
  const events = [
    ev(1, '2026-12-01', 'money_in', 1000),
    ev(2, '2026-12-01', 'buy', 100),
    ev(3, '2026-12-10', 'sell', 100),
  ];
  const lines = (more: typeof events, priceDay: string, day = '2026-12-05') =>
    planOf(
      {
        events: [...events, ...more],
        closes: new Map([['A', new Map([[priceDay, 10]])]]),
        names: new Map([['A', 'A plc']]),
        cases: new Map([['A', newCase(day, { verdict: 'stands', share: 1 })]]),
        bounds: BOUNDS,
      },
      TODAY
    ).lines;

  it('follows a stock that was sold only when it was looked at again', () => {
    expect(lines([], TODAY)).toEqual([]);
    expect(lines([], TODAY, '2026-12-11')).toHaveLength(1);
  });

  it('compares with the price on the day of the check, also after a split', () => {
    const split = { ...ev(5, '2026-12-28', 'buy'), kind: 'split' as const, quantity: 2 };
    const verdict = (then: number) =>
      planOf(
        {
          events: [ev(1, '2026-12-01', 'money_in', 1000), ev(2, '2026-12-01', 'buy', 100), split],
          closes: new Map([
            [
              'A',
              new Map([
                ['2026-12-20', then],
                [TODAY, 3],
              ]),
            ],
          ]),
          names: new Map([['A', 'A plc']]),
          cases: new Map([['A', newCase('2026-12-21', { verdict: 'stands', share: 10 })]]),
          bounds: BOUNDS,
        },
        TODAY
      ).lines[0].verdict;
    expect(verdict(6)).toBe('more'); // 3 in today's shares: it did not fall
    expect(verdict(10)).toBe('look');
  });

  it('counts the days since it was bought again', () => {
    const again = [ev(4, '2026-12-20', 'buy', 100)];
    expect(heldSince([...events, ...again]).get('A')).toBe('2026-12-20');
    expect(lines(again, TODAY)[0].days).toBe(9);
  });

  it('acts on a price of 5 days ago and not on an older one', () => {
    const again = [ev(4, '2026-12-20', 'buy', 100)];
    expect(lines(again, addDays(TODAY, -5))[0].price_known).toBe(true);
    expect(lines(again, addDays(TODAY, -6))[0].price_known).toBe(false);
  });
});

it('knows how much the basket moves, where cash does not', () => {
  const prices = new Map<string, number>();
  for (let i = 0, x = 100; i < 300; i++) {
    x *= i % 2 ? 0.991 : 1.011;
    prices.set(addDays('2026-01-01', i), x);
  }
  const moves = new Map([
    ['A', returns(prices)],
    ['B', returns(prices)],
  ]);
  const of = (shares: Record<string, number>) =>
    basketVolatility(new Map(Object.entries(shares)), moves);
  expect(of({ A: 0.6, B: 0.2 })).toBeCloseTo(of({ A: 1 })! * 0.8, 9);
  expect(of({ A: 0.5, C: 0.5 })).toBeNull();
  expect(of({})).toBe(0);
});

describe('a held stock that Claude gives no place', () => {
  const none = { share: 0, share_why: 'B is better.' };
  const one = (stock: Stock, cash = 8300, bounds: Partial<Bounds> = {}, rest: Stock[] = []) =>
    make([stock, ...rest], cash, 10_000, bounds).by.A;
  const A = held('A', 1700, none);

  it('stays while a better one can be bought beside it', () => {
    expect(one(A)).toMatchObject({ verdict: 'hold', causes: [], amount: null });
    expect(one(A).reason).toBe(
      "Keep for now, don't add more. Others deserve new money more: B is better"
    );
  });

  it('makes way when there is no place, cash or room in the sector', () => {
    expect(one(A, 8300, { stocks: 1 }).causes).toEqual([['no_place', expect.any(String)]]);
    expect(one(A, 8300, { stocks: 1 }).verdict).toBe('look');
    expect([700, 699].map(cash => one(A, cash).verdict)).toEqual(['hold', 'look']); // 5% to keep and 2% for a trade
    const same = (value: number) => [held('B', value, { sector: 'A' })];
    const room = (value: number) => one(A, 5000, {}, same(value)).verdict;
    expect([1600, 1601].map(room)).toEqual(['hold', 'look']); // 35% less 2%
  });

  it('makes no way in its first 30 days, except by the choice of the user', () => {
    const young = { ...A, since: addDays(TODAY, -29) };
    expect(one(young, 8300, { stocks: 1 }).verdict).toBe('hold');
    const mine = held('A', 1700, { ...none, by: 'you' });
    expect(one({ ...mine, since: TODAY }).verdict).toBe('look');
    const gone = held('A', 1700, { ...none, ...GONE });
    expect(one({ ...gone, since: TODAY }).verdict).toBe('sell');
  });
});

it('a doubt asks for a look for 3 days, and then waits for the review day', () => {
  const doubt = (days: number, more: Partial<Case> = {}) => {
    const review = addDays(TODAY, 5);
    const said = { verdict: 'unclear', summary: 'A new law.', review, share: 15 } as const;
    const day = addDays(TODAY, -days);
    return make([held('A', 1000, { ...said, day, ...more })], 9000, 10_000).by.A;
  };
  expect(doubt(2).verdict).toBe('look');
  // it is still no reason to buy more, and still a cause: it must not be told again
  expect(doubt(3)).toMatchObject({ verdict: 'hold', amount: null });
  expect(doubt(3).causes).toEqual(doubt(2).causes);
  expect(doubt(3).reason).toBe(
    "Keep for now, don't add more. Open doubt: A new law. Look again on 3 Jan 2027"
  );
  expect(doubt(3, { review: null }).verdict).toBe('look');
  expect(doubt(3, { review: TODAY }).verdict).toBe('look');
  expect(doubt(3, { sell_below: 10 }).verdict).toBe('look');
  expect(doubt(3, { heard: addDays(TODAY, -3) }).verdict).toBe('hold');
});
