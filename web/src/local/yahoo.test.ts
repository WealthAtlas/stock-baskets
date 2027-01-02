/** On answers saved from Yahoo on 29 and 30 December 2026. */
import { expect, test } from 'vitest';
import { MARKETS } from './markets';
import { check, type Wanted } from './sources';
import { FIELDS, merge, query, read, readChart } from './yahoo';

const none = { filters: [], sectors: [], industries: [] };

test('figures are in percent, and unknown is null', () => {
  const x = read('TCS.NS', {
    longName: 'Tata Consultancy Services Limited',
    currency: 'INR',
    returnOnEquity: 0.45573002,
    debtToEquity: 9.83,
    revenueGrowth: 0.112,
    dividendYield: 1.93,
    trailingPE: 17.3188,
    currentPrice: 2470.7,
  });
  expect(x).toMatchObject({ roe: 45.573, debt_to_equity: 9.83, sales_growth_quarter: 11.2 });
  expect(x).toMatchObject({ dividend_yield: 1.93, pe: 17.3188, price: 2470.7 });
  expect(x).toMatchObject({ pb: null, results_expected: null, cash_yield: null });
  expect(() => read('NOPE.NS', {})).toThrow("doesn't know");
});

test('London is quoted in pence, and accounts in another currency give no multiples', () => {
  const vodafone = {
    summary: {
      defaultKeyStatistics: { priceToBook: { raw: 81.72715, fmt: '81.73' }, trailingEps: -22 },
      financialData: { currentPrice: { raw: 126.95 }, freeCashflow: { raw: 5 }, profitMargins: {} },
    },
    quote: { currency: 'GBp', priceToBook: 0.8172715, marketCap: 100, financialCurrency: 'GBP' },
  };
  const info = merge(vodafone.summary, vodafone.quote);
  expect(read('VOD.L', info)).toMatchObject({
    currency: 'GBP',
    price: 1.2695,
    earnings_per_share: -0.22,
    market_cap: 100,
    pb: 0.8173, // the quote's: the summary divides pence by pounds
    cash_yield: 5,
    net_margin: null,
  });
  const euros = read('VOD.L', { ...info, financialCurrency: 'EUR' });
  expect([euros.pb, euros.cash_yield, euros.price]).toEqual([null, null, 1.2695]);
});

test('closes are adjusted, one for each day, and a day without a price is left out', () => {
  const at = (text: string) => Date.parse(text) / 1000;
  const chart = {
    meta: { exchangeTimezoneName: 'Asia/Kolkata' },
    timestamp: [
      '2026-12-27T20:00Z',
      '2026-12-29T03:45Z',
      '2026-12-30T03:45Z',
      '2026-12-30T09:00Z',
    ].map(at),
    indicators: {
      quote: [{ close: [110, null, 120, 130], volume: [10, 10, null, 100] }],
      adjclose: [{ adjclose: [100, null, 120, 130] }],
    },
  };
  const { closes, turnover } = readChart(chart, false);
  expect([...closes]).toEqual([
    ['2026-12-28', 100],
    ['2026-12-30', 130],
  ]);
  expect(turnover).toBe((1000 + 13000) / 2);
  expect(readChart(chart, true).turnover).toBe(70);
});

test("a search becomes Yahoo's question, and a wrong one says what there is", () => {
  const filters = [{ field: 'pe', min: 5, max: 25 }];
  const x = query(MARKETS.INR, { filters, sectors: ['Industrials'], industries: ['Auto Parts'] });
  const is = (field: string, of: string) => ({ operator: 'EQ', operands: [field, of] });
  const any = (...operands: unknown[]) => ({ operator: 'OR', operands });
  expect(x).toEqual({
    operator: 'AND',
    operands: [
      is('region', 'in'),
      any(is('exchange', 'NSI')),
      any(any(is('sector', 'Industrials')), any(is('industry', 'Auto Parts'))),
      { operator: 'GTE', operands: [FIELDS.pe, 5] },
      { operator: 'LTE', operands: [FIELDS.pe, 25] },
    ],
  });
  const ask = (more: Partial<Wanted>) => () => check({ ...none, ...more });
  expect(ask({ filters: [{ field: 'luck', min: 1, max: null }] })).toThrow('No such filter');
  expect(ask({ filters: [{ field: 'pe', min: null, max: null }] })).toThrow('needs a min');
  expect(ask({ sectors: ['Shops'] })).toThrow('No such sector');
  expect(ask({ industries: ['Cars'] })).toThrow('No such industry: Cars');
});

test('what analysts expect is known from 3 of them, and a smaller loss is a rise', () => {
  const info = (analysts: number, now: number, before: number) =>
    merge(
      {
        earningsTrend: {
          trend: [
            { period: '0y', revenueEstimate: { growth: { raw: 9 }, numberOfAnalysts: { raw: 9 } } },
            {
              period: '+1y',
              earningsEstimate: { numberOfAnalysts: { raw: analysts } },
              revenueEstimate: { growth: { raw: 0.71739995 }, numberOfAnalysts: { raw: analysts } },
              epsTrend: { current: { raw: now }, '90daysAgo': { raw: before } },
            },
          ],
        },
      },
      { currency: 'USD' }
    );
  const of = (...x: Parameters<typeof info>) => {
    const { sales_growth_expected, profit_estimate_change_90d } = read('X', info(...x));
    return [sales_growth_expected, profit_estimate_change_90d];
  };
  expect(of(3, 1.2, 1)).toEqual([71.74, 20]);
  expect(of(3, -0.5, -1)).toEqual([71.74, 50]);
  expect(of(3, 0, 1)).toEqual([71.74, null]);
  expect(of(2, 1.2, 1)).toEqual([null, null]);
  expect(read('X', { currency: 'USD' }).sales_growth_expected).toBeNull();
});
