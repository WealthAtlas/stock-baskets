/**
 * Yahoo's figures and screener, through the wealth-runner: one of the sources of sources.ts, and the only file that knows the names in its answers. Not an official API: it can
 * break without notice, and a basket's growth doesn't depend on it. Every percentage here is in percent.
 */
import { Refused } from '../business/changes';
import type { Day } from '../business/days';
import type { Prices } from '../business/growth';
import type { Index } from './db';
import { call, note } from './logs';
import { symbolThere, type Market } from './markets';
import type { Field, Fundamentals, History, Known, Past, Screener, Wanted } from './sources';
import { yahoo } from './yahooCalls';

const name = 'Yahoo';
/** Stocks on a page of the screener: the most that it gives at once. */
const PAGE = 250;
/** Symbols in one question for quotes. */
const TOGETHER = 100;

/** Our fields in the screener. */
export const FIELDS: Record<Field, string> = {
  market_cap: 'intradaymarketcap',
  pe: 'peratio.lasttwelvemonths',
  pb: 'pricebookratio.quarterly',
  peg: 'pegratio_5y',
  debt_to_equity: 'totaldebtequity.lasttwelvemonths',
  current_ratio: 'currentratio.lasttwelvemonths',
  roe: 'returnonequity.lasttwelvemonths',
  net_margin: 'netincomemargin.lasttwelvemonths',
  sales_growth: 'totalrevenues1yrgrowth.lasttwelvemonths',
  profit_growth: 'netincome1yrgrowth.lasttwelvemonths',
  dividend_yield: 'forward_dividend_yield',
  change_52w: 'fiftytwowkpercentchange',
  daily_volume: 'avgdailyvol3m',
};
/** Our markets in the screener. */
const PLACES: Record<string, { region: string; exchanges: readonly string[] }> = {
  EUR: { region: 'de', exchanges: ['GER'] },
  GBP: { region: 'gb', exchanges: ['LSE'] },
  INR: { region: 'in', exchanges: ['NSI'] },
  USD: { region: 'us', exchanges: ['NMS', 'NGM', 'NCM', 'NYQ', 'ASE'] },
};

// --- the screener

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
  const { region, exchanges } = PLACES[m.code];
  const parts: Query[] = [
    { operator: 'EQ', operands: ['region', region] },
    isIn('exchange', exchanges),
  ];
  const where = [
    ...(x.sectors.length ? [isIn('sector', x.sectors)] : []),
    ...(x.industries.length ? [isIn('industry', x.industries)] : []),
  ];
  if (where.length) parts.push(where.length > 1 ? { operator: 'OR', operands: where } : where[0]);
  for (const f of x.filters) {
    const field = FIELDS[f.field as Field];
    if (f.min !== null) parts.push({ operator: 'GTE', operands: [field, f.min] });
    if (f.max !== null) parts.push({ operator: 'LTE', operands: [field, f.max] });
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
async function ask(q: Query, offset: number): Promise<{ total: number; quotes: Quote[] }> {
  const { finance } = await yahoo<{
    finance: { result: { total: number; quotes: Quote[] }[] };
  }>({ call: 'screen', query: q, offset, size: PAGE });
  return finance.result[0];
}

/** One for which Yahoo lacks a filtered figure does not pass. */
async function screen(
  m: Market,
  x: Wanted
): Promise<{ total: number; found: Map<string, string> }> {
  const { total, quotes } = await call(
    name,
    `screen ${m.market}`,
    () => ask(query(m, x), 0),
    said => `${said.total} stocks pass`,
    x
  );
  return { total, found: new Map(quotes.map(q => [q.symbol, q.longName || q.shortName || ''])) };
}

/** Those in the currency of the market. */
async function all(m: Market): Promise<Index[]> {
  const out = new Map<string, string>();
  for (let offset = 0; ; offset += PAGE) {
    const { total, quotes } = await ask(
      query(m, { filters: [], sectors: [], industries: [] }),
      offset
    );
    for (const x of quotes) {
      const named = x.longName || x.shortName;
      const currency = x.currency === 'GBp' ? 'GBP' : x.currency;
      if (named && currency === m.code && x.quoteType === 'EQUITY' && !out.has(x.symbol))
        out.set(x.symbol, named);
    }
    if (offset + PAGE >= total || !quotes.length) break;
  }
  if (!out.size) throw new Error("Yahoo's list is empty");
  return [...out].map(([symbol, named]) => ({ symbol: symbolThere(m, symbol), name: named }));
}

export const screener: Screener = { name, screen, all };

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
  const said = await yahoo<{ chart: { result: Chart[] } }>({
    call: 'chart',
    symbol,
    days,
  });
  return said.chart.result[0];
}

/** The closes, adjusted for splits and dividends, and the money traded on a usual day of the last 60. */
export function readChart(x: Chart, pence: boolean): Past {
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
    name,
    `exchange rate ${of} to ${to}`,
    async () => readChart(await chart(`${of}${to}=X`, 7), false),
    x => `${x.closes.size} days`
  );
  const last = [...closes.values()].at(-1);
  if (last === undefined) throw new Error(`There is no exchange rate from ${of} to ${to}`);
  return last;
}

/** A year of an index, stock or fund in its own currency. Only for how much it moves. */
export const indexCloses = (symbol: string): Promise<Prices> =>
  call(
    name,
    `a year of prices of ${symbol}`,
    async () => readChart(await chart(symbol, 365), false).closes,
    x => `${x.size} days`
  );

export const history: History = {
  name,
  past: async (m, symbol) => readChart(await chart(symbol, 731), m.code === 'GBP'),
};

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

/** An estimate by fewer is an opinion, and taken as unknown. */
const ANALYSTS = 3;

/** What analysts expect of the next financial year, in %. A share of the old estimate, so its currency doesn't matter. */
function expected(info: Info) {
  const years = Array.isArray(info.trend) ? info.trend.filter(isObject) : [];
  const next = years.find(x => x.period === '+1y') ?? {};
  const at = (part: string, key: string) => {
    const x = isObject(next[part]) ? next[part][key] : null;
    const raw = isObject(x) ? x.raw : x;
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
  };
  const known = (part: string) => (at(part, 'numberOfAnalysts') ?? 0) >= ANALYSTS;
  const sales = known('revenueEstimate') ? at('revenueEstimate', 'growth') : null;
  const [now, before] = [at('epsTrend', 'current'), at('epsTrend', '90daysAgo')];
  return {
    sales_growth_expected: sales === null ? null : round(sales * 100),
    // over its size without the sign, so that a smaller loss is a rise; Yahoo's 0 is a gap
    profit_estimate_change_90d:
      known('earningsEstimate') && now && before
        ? round(((now - before) / Math.abs(before)) * 100)
        : null,
  };
}

/** Yahoo's answer under our names. Null is unknown. Growth here is of the last quarter on the same one a year before. */
export function read(symbol: string, info: Info): Known {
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
    ...expected(info),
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

interface Quotes {
  quoteResponse: { result: Quote[] };
}
interface Summary {
  quoteSummary: { result: Info[] };
}

/** Of one stock, now. */
const one = (symbol: string) =>
  call(
    name,
    `figures of ${symbol}`,
    async () => {
      const [summary, quotes] = await Promise.all([
        yahoo<Summary>({ call: 'summary', symbol }, true),
        yahoo<Quotes>({ call: 'quote', symbols: [symbol] }),
      ]);
      const [quote] = quotes.quoteResponse.result;
      if (!quote) throw new Refused(`Yahoo doesn't know ${symbol}`);
      return read(symbol, merge(summary.quoteSummary.result[0], quote));
    },
    () => 'read'
  );

/** The quotes at once, the rest of each when it is asked for. */
async function many(symbols: readonly string[]) {
  const out = new Map<string, () => Promise<Known>>();
  for (let i = 0; i < symbols.length; i += TOGETHER)
    try {
      const some = symbols.slice(i, i + TOGETHER);
      const { quoteResponse } = await yahoo<Quotes>({ call: 'quote', symbols: some });
      for (const quote of quoteResponse.result)
        out.set(quote.symbol, async () => {
          const { symbol } = quote;
          const { quoteSummary } = await yahoo<Summary>({ call: 'summary', symbol });
          return read(symbol, merge(quoteSummary.result[0], quote));
        });
    } catch (e) {
      note(name, `no quotes: ${(e as Error).message}`, { level: 'WARNING' });
    }
  return out;
}

export const fundamentals: Fundamentals = { name, one, many };
