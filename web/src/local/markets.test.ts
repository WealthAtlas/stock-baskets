/** The price scripts to start from (configs/), run here on saved answers of Yahoo and NSE. Never the network. */
import { expect, test } from 'vitest';
import type { Day } from '../business/days';
import { indexSymbol, MARKETS, marketSymbol, stockScript } from './markets';
import { read } from './scripts';

const { GBP, INR, USD } = MARKETS;
type Fetch = (url: string) => Promise<unknown>;
async function run(script: string, fetch: Fetch, from: Day, to: Day) {
  const exports: { getPrices?: (from: Day, to: Day) => Promise<unknown> } = {};
  new Function('exports', 'fetch', script)(exports, fetch);
  return read(await exports.getPrices!(from, to), from, to);
}
const said = (result: object) => ({
  ok: true,
  status: 200,
  json: async () => ({ chart: { result: [result] } }),
});

/** NVDA's 10-for-1 split of 10 June 2024: Yahoo's closes before it are already divided by 10. */
const nvidia = (currency: string, home = USD) =>
  run(
    stockScript(home, 'yahoo', 'NVDA'),
    async () =>
      said({
        meta: { currency, longName: 'NVIDIA', exchangeTimezoneName: 'America/New_York' },
        timestamp: [1717767000, 1718026200, 1718112600], // 09:30 in New York on 7, 10 and 11 June
        indicators: { quote: [{ close: [120.888, 121.79, null] }] },
        events: { splits: { 1718026200: { date: 1718026200, numerator: 10, denominator: 1 } } },
      }),
    '2024-06-07',
    '2024-06-12'
  );

test("Yahoo's closes are turned back into prices as traded", async () => {
  const { prices, splits } = await nvidia('USD');
  expect(prices).toEqual({ '2024-06-07': expect.closeTo(1208.88), '2024-06-10': 121.79 });
  expect(splits).toEqual({ '2024-06-10': 10 });
  expect((await nvidia('GBp', GBP)).prices['2024-06-10']).toBeCloseTo(1.2179); // pence
});

test("NSE's file of the day before is not a price", async () => {
  const rows =
    'SYMBOL, SERIES, DATE1, CLOSE_PRICE\nTCS, EQ, 07-Jun-2024, 3893.95\nTCS, BL, 07-Jun-2024, 1';
  const fetch = async () => ({ ok: true, status: 200, text: async () => rows }); // every day the same
  const { prices } = await run(stockScript(INR, 'nse', 'TCS'), fetch, '2024-06-07', '2024-06-12');
  expect(prices).toEqual({ '2024-06-07': 3893.95 });
});

/** A price of 200 on Friday 5 and Monday 8 June 2026, with these rates of the pair that Yahoo is asked for. */
async function converted(own: string, to: string, rates: Record<Day, number | null>) {
  const result = (currency: string, days: Record<Day, number | null>) => ({
    meta: { currency, exchangeTimezoneName: 'Europe/London' },
    timestamp: Object.keys(days).map(d => Date.parse(`${d}T12:00:00Z`) / 1000),
    indicators: { quote: [{ close: Object.values(days) }] },
  });
  const strongest = ['GBP', 'EUR', 'USD', 'INR'];
  const pair = [own, to].sort((a, b) => strongest.indexOf(a) - strongest.indexOf(b)).join('');
  const fetch = async (url: string) => {
    const fx = /([A-Z]{6})=X/.exec(url);
    if (fx) expect(fx[1]).toBe(pair);
    return said(fx ? result('', rates) : result(own, { '2026-06-05': 200, '2026-06-08': 200 }));
  };
  const symbol = { USD: 'X.US', EUR: 'X.DE', GBP: 'X.L' }[own]!;
  const script = stockScript(MARKETS[to], 'yahoo', symbol);
  const answer = await run(script, fetch, '2026-06-01', '2026-06-30');
  expect(answer.currency).toBe(to);
  return Object.values(answer.prices);
}

test('a price of another market is converted at the rate of its day, and unknown without a recent one', async () => {
  const rates = { '2026-06-05': 1.25, '2026-06-08': 1.6 };
  expect(await converted('USD', 'GBP', rates)).toEqual([160, 125]);
  expect(await converted('GBP', 'USD', rates)).toEqual([250, 320]);
  const holiday = { '2026-06-05': 1.25, '2026-06-08': null };
  expect(await converted('EUR', 'GBP', holiday)).toEqual([160, 160]);
  expect(await converted('USD', 'GBP', { '2026-05-30': 1.25, '2026-06-09': 2 })).toEqual([160]);
  await expect(converted('USD', 'GBP', { '2026-06-09': 1.25 })).rejects.toThrow('no price');
});

test('a symbol says which market when it is not the home one', () => {
  const pairs = {
    [' reliance']: [INR, 'RELIANCE.NS'],
    'ABC.BO': [INR, 'ABC.BO'],
    'M&M': [INR, 'M&M.NS'],
    'BP.': [GBP, 'BP.L'],
    'BT.A': [GBP, 'BT-A.L'],
    'vod.l': [GBP, 'VOD.L'],
    'VOD.US': [GBP, 'VOD'],
    'brk.b.us': [GBP, 'BRK-B'],
    'ASME.DE': [GBP, 'ASME.DE'],
    'brk.b': [USD, 'BRK-B'],
    'VOD.L': [USD, 'VOD.L'],
  } as const;
  for (const [typed, [home, is]] of Object.entries(pairs))
    expect(marketSymbol(home, typed)).toBe(is);
  const indexes = ['^gspc', 'vwrp.l', 'AAPL.US', 'VUSA'].map(x => indexSymbol(GBP, x));
  expect(indexes).toEqual(['^GSPC', 'VWRP.L', 'AAPL', 'VUSA.L']);
  // what is typed never becomes code
  expect(stockScript(INR, 'yahoo', "x';alert(1)//")).toContain("SYMBOL = 'X;ALERT(1)//.NS'");
});
