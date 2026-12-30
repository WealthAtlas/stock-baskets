/**
 * Yahoo's figures and screener, through the wealth-runner: the only file that knows their names. Not an official API: it can
 * break without notice, and a basket's growth doesn't depend on it. Every percentage here is in percent.
 */
import type { Angle } from '../advisor/rules';
import { Refused } from '../business/changes';
import type { Day } from '../business/days';
import type { Prices } from '../business/growth';
import type { Candidate, Figures } from '../business/ranking';
import { INDUSTRIES } from './industries';
import { call, note } from './logs';
import type { Market } from './markets';
import { runner } from './net';

/** Candidates in one scan, the largest companies first. Also the most that Yahoo gives at once. */
export const MOST = 250;
/** Companies read side by side. */
const AT_ONCE = 6;
/** Symbols in one question for quotes. */
const TOGETHER = 100;
const DAY = 86_400;

/** name -> Yahoo's own field, and what it means */
export const FIELDS: Record<string, readonly [field: string, about: string]> = {
  market_cap: ['intradaymarketcap', 'in the currency of the market'],
  pe: ['peratio.lasttwelvemonths', 'price to earnings, last 12 months'],
  pb: ['pricebookratio.quarterly', 'price to book'],
  peg: ['pegratio_5y', 'P/E to expected growth. Few companies have it'],
  debt_to_equity: ['totaldebtequity.lasttwelvemonths', '%: 100 is as much debt as equity'],
  current_ratio: ['currentratio.lasttwelvemonths', 'current assets to current liabilities'],
  roe: ['returnonequity.lasttwelvemonths', 'return on equity, %'],
  net_margin: ['netincomemargin.lasttwelvemonths', '%'],
  sales_growth: ['totalrevenues1yrgrowth.lasttwelvemonths', '%, last 12 months on the 12 before'],
  profit_growth: ['netincome1yrgrowth.lasttwelvemonths', '%, last 12 months on the 12 before'],
  dividend_yield: ['forward_dividend_yield', '%'],
  change_52w: ['fiftytwowkpercentchange', 'price change over 52 weeks, %'],
  daily_volume: ['avgdailyvol3m', 'shares a day, average of 3 months'],
};
export const ABOUT = Object.fromEntries(Object.entries(FIELDS).map(([k, [, about]]) => [k, about]));
export const SECTORS = Object.keys(INDUSTRIES);

// --- the screener

/** What a search asks for; a limit without a `why` is one too. */
export type Wanted = Pick<Angle, 'sectors' | 'industries'> & {
  filters: Omit<Angle['filters'][number], 'why'>[];
};
/** Yahoo's own tree of operators. */
interface Query {
  operator: string;
  operands: (Query | string | number)[];
}

/** A stock passes when it is in one of the sectors or one of the industries, and passes every filter. */
export function query(m: Market, x: Wanted): Query {
  const isIn = (field: string, some: readonly string[]): Query => ({
    operator: 'OR',
    operands: some.map(one => ({ operator: 'EQ', operands: [field, one] })),
  });
  const unknown = (some: string[], all: string[]) =>
    [...new Set(some.filter(s => !all.includes(s)))].sort().join(', ');
  const sectors = unknown(x.sectors, SECTORS);
  if (sectors) throw new Refused(`No such sector: ${sectors}. There are: ${SECTORS.join(', ')}`);
  const industries = unknown(x.industries, Object.values(INDUSTRIES).flat());
  if (industries) throw new Refused(`No such industry: ${industries}`);
  const parts: Query[] = [
    { operator: 'EQ', operands: ['region', m.region] },
    isIn('exchange', m.exchanges),
  ];
  const where = [
    ...(x.sectors.length ? [isIn('sector', x.sectors)] : []),
    ...(x.industries.length ? [isIn('industry', x.industries)] : []),
  ];
  if (where.length) parts.push(where.length > 1 ? { operator: 'OR', operands: where } : where[0]);
  for (const f of x.filters) {
    if (!Object.hasOwn(FIELDS, f.field))
      throw new Refused(`No such filter: ${f.field}. There are: ${Object.keys(FIELDS).join(', ')}`);
    if (f.min === null && f.max === null)
      throw new Refused(`${f.field} needs a min, a max or both`);
    const [name] = FIELDS[f.field];
    if (f.min !== null) parts.push({ operator: 'GTE', operands: [name, f.min] });
    if (f.max !== null) parts.push({ operator: 'LTE', operands: [name, f.max] });
  }
  return { operator: 'AND', operands: parts };
}

type Info = Record<string, unknown>;
interface Quote extends Info {
  symbol: string;
  longName?: string;
  shortName?: string;
  currency?: string;
  quoteType?: string;
}

/** One page of the screener, the largest companies first. */
export async function ask(q: Query, offset: number): Promise<{ total: number; quotes: Quote[] }> {
  const { finance } = await runner<{
    finance: { result: { total: number; quotes: Quote[] }[] };
  }>('/yahoo', { call: 'screen', query: q, offset, size: MOST });
  return finance.result[0];
}

/** How many stocks pass all filters, and the largest of them with their names. One for which Yahoo lacks a filtered figure does not pass. */
export async function screen(
  m: Market,
  x: Wanted
): Promise<{ total: number; found: Map<string, string> }> {
  const asked = query(m, x);
  const { total, quotes } = await call(
    'Yahoo',
    `screen ${m.market}`,
    () => ask(asked, 0),
    said => `${said.total} stocks pass`,
    x
  );
  return { total, found: new Map(quotes.map(q => [q.symbol, q.longName || q.shortName || ''])) };
}

// --- prices

interface Chart {
  meta: { exchangeTimezoneName: string };
  timestamp?: number[];
  indicators: {
    quote: { close?: (number | null)[]; volume?: (number | null)[] }[];
    adjclose?: { adjclose?: (number | null)[] }[];
  };
}

/** Daily, up to now. */
async function chart(symbol: string, days: number): Promise<Chart> {
  const to = Math.floor(Date.now() / 1000);
  const said = await runner<{ chart: { result: Chart[] } }>('/yahoo', {
    call: 'chart',
    symbol,
    from: to - days * DAY,
    to,
  });
  return said.chart.result[0];
}

/** The closes, adjusted for splits and dividends, and the money traded on a usual day of the last 60. */
export function history(x: Chart, pence: boolean): { closes: Prices; turnover: number | null } {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: x.meta.exchangeTimezoneName });
  const [{ close = [], volume = [] }] = x.indicators.quote;
  const adjusted = x.indicators.adjclose?.[0]?.adjclose ?? close; // an exchange rate has none
  const closes = new Map<Day, number>();
  const traded = new Map<Day, number>();
  (x.timestamp ?? []).forEach((seconds, i) => {
    const price = adjusted[i];
    if (!price || !(price > 0)) return;
    const day = format.format(seconds * 1000); // the price of now comes as a row of its own, on the same day
    closes.set(day, price);
    traded.set(day, (price * (volume[i] ?? 0)) / (pence ? 100 : 1));
  });
  const last = [...traded.values()].slice(-60).sort((a, b) => a - b);
  const half = last.length >> 1;
  const middle = last.length % 2 ? last[half] : (last[half - 1] + last[half]) / 2;
  return { closes, turnover: last.length ? middle : null };
}

/** What one unit of a currency is worth in another, at the last close. */
export async function rate(of: string, to: string): Promise<number> {
  if (of === to) return 1;
  const { closes } = await call(
    'Yahoo',
    `exchange rate ${of} to ${to}`,
    async () => history(await chart(`${of}${to}=X`, 7), false),
    x => `${x.closes.size} days`
  );
  const last = [...closes.values()].at(-1);
  if (last === undefined) throw new Error(`There is no exchange rate from ${of} to ${to}`);
  return last;
}

/** A year of an index, stock or fund in its own currency. Only for how much it moves. */
export const indexCloses = (symbol: string): Promise<Prices> =>
  call(
    'Yahoo',
    `a year of prices of ${symbol}`,
    async () => history(await chart(symbol, 365), false).closes,
    x => `${x.size} days`
  );

// --- companies

const isObject = (x: unknown): x is Info =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * Yahoo's two answers on one stock as one list. The quote wins: it has the P/E, the price to book and the dividend yield of a
 * London stock right, where the summary divides pence by pounds.
 */
export function merge(summary: Info, quote: Info): Info {
  const out: Info = {};
  for (const part of [...Object.values(summary).filter(isObject), quote])
    for (const [k, v] of Object.entries(part)) {
      const x = isObject(v) ? v.raw : v; // {raw: 1.5, fmt: "1.50"}
      if (x !== undefined && x !== null) out[k] = x;
    }
  return out;
}

const round = (x: number) => (Number.isInteger(x) ? x : Math.round(x * 1e4) / 1e4);

/** Yahoo's answer under our names. Null is unknown. Growth here is of the last quarter on the same one a year before. */
export function read(symbol: string, info: Info): Figures & { currency: string } {
  if (typeof info.currency !== 'string' || !info.currency)
    throw new Refused(`Yahoo doesn't know ${symbol}`);
  const number = (key: string, times = 1) => {
    const x = info[key];
    return typeof x === 'number' && Number.isFinite(x) ? round(x * times) : null;
  };
  const text = (...keys: string[]) => {
    const x = keys.map(k => info[k]).find(Boolean);
    return typeof x === 'string' ? x.replaceAll('\u00a0', ' ') : null;
  };
  const pence = info.currency === 'GBp';
  const price = pence ? 0.01 : 1;
  const currency = pence ? 'GBP' : info.currency;
  // accounts in another currency than the price: Yahoo divides one by the other without converting
  const same = (info.financialCurrency ?? currency) === currency;
  const freeCash = number('freeCashflow');
  const cap = number('marketCap');
  const results = info.earningsTimestampStart;
  return {
    symbol,
    name: text('longName', 'shortName'),
    sector: text('sector'),
    industry: text('industry'),
    business: text('longBusinessSummary'),
    currency,
    price: number('currentPrice', price),
    market_cap: cap,
    pe: number('trailingPE'),
    forward_pe: number('forwardPE'),
    earnings_per_share: number('trailingEps', price),
    pb: same ? number('priceToBook') : null,
    ev_to_ebitda: same ? number('enterpriseToEbitda') : null,
    cash_yield: same && freeCash !== null && cap ? round((freeCash / cap) * 100) : null,
    debt_to_equity: number('debtToEquity'),
    current_ratio: number('currentRatio'),
    roe: number('returnOnEquity', 100),
    net_margin: number('profitMargins', 100),
    operating_margin: number('operatingMargins', 100),
    sales_growth_quarter: number('revenueGrowth', 100),
    profit_growth_quarter: number('earningsGrowth', 100),
    dividend_yield: number('dividendYield'),
    change_52w: number('fiftyTwoWeekChangePercent'),
    high_52w: number('fiftyTwoWeekHigh', price),
    low_52w: number('fiftyTwoWeekLow', price),
    average_200d: number('twoHundredDayAverage', price),
    daily_volume: number('averageVolume'),
    results_expected:
      typeof results === 'number' && results
        ? new Date(results * 1000).toISOString().slice(0, 10)
        : null,
  };
}

/** Of one stock, now. */
export const figures = (symbol: string) =>
  call(
    'Yahoo',
    `figures of ${symbol}`,
    async () => {
      const [summary, quotes] = await Promise.all([
        runner<{ quoteSummary: { result: Info[] } }>('/yahoo', { call: 'summary', symbol }),
        runner<{ quoteResponse: { result: Quote[] } }>('/yahoo', {
          call: 'quote',
          symbols: [symbol],
        }),
      ]);
      const [quote] = quotes.quoteResponse.result;
      if (!quote) throw new Refused(`Yahoo doesn't know ${symbol}`);
      return read(symbol, merge(summary.quoteSummary.result[0], quote));
    },
    () => 'read'
  );

export type Company = Candidate & { figures: Figures & { currency: string } };

/**
 * Figures and 2 years of prices. Without those that Yahoo doesn't know, or that are in another currency: London also lists
 * foreign shares, and a basket in pounds can't hold those. `done` hears how many are ready.
 */
export async function candidates(
  m: Market,
  symbols: readonly string[],
  done: (ready: number) => void = () => undefined
): Promise<Company[]> {
  const quotes = new Map<string, Quote>();
  for (let i = 0; i < symbols.length; i += TOGETHER)
    try {
      const some = symbols.slice(i, i + TOGETHER);
      const said = await runner<{ quoteResponse: { result: Quote[] } }>('/yahoo', {
        call: 'quote',
        symbols: some,
      });
      for (const q of said.quoteResponse.result) quotes.set(q.symbol, q);
    } catch (e) {
      void note('Yahoo', `no quotes: ${(e as Error).message}`, { level: 'WARNING' });
    }
  let ready = 0;
  const one = async (symbol: string): Promise<Company | null> => {
    try {
      const quote = quotes.get(symbol);
      if (!quote) throw new Refused(`Yahoo doesn't know ${symbol}`);
      const [summary, prices] = await Promise.all([
        runner<{ quoteSummary: { result: Info[] } }>('/yahoo', { call: 'summary', symbol }),
        chart(symbol, 731).catch(() => null), // its figures are still worth something
      ]);
      const figures = read(symbol, merge(summary.quoteSummary.result[0], quote));
      if (figures.currency !== m.code) return null;
      const { closes, turnover } = prices
        ? history(prices, m.code === 'GBP')
        : { closes: new Map(), turnover: null };
      return { symbol, figures, closes, turnover, min_turnover: m.min_turnover };
    } catch (e) {
      // one stock must not lose the others
      void note('Yahoo', `no figures for ${symbol}: ${(e as Error).message}`);
      return null;
    } finally {
      done(++ready);
    }
  };
  return call(
    'Yahoo',
    `figures and 2 years of prices of ${symbols.length} stocks`,
    async () => {
      const out = new Map<string, Company>();
      const left = [...symbols];
      const next = async (): Promise<void> => {
        for (let s = left.shift(); s !== undefined; s = left.shift()) {
          const x = await one(s);
          if (x) out.set(s, x);
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, next));
      return symbols.flatMap(s => out.get(s) ?? []);
    },
    x => `${x.length} read`
  );
}
