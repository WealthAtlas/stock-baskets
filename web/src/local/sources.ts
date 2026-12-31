/**
 * Where the figures of companies come from: for each market, who answers for the search, the figures and the past prices. The rest of
 * the app asks here and names no source, so that another one is a new file like yahoo.ts and a changed line in SOURCES.
 *
 * Every source speaks our names: the symbols of `marketSymbol`, the fields below, the figures of ranking.ts. Unknown is null.
 * A source is never changed for another by itself: two of them work out the same figure differently, which would move the scores.
 */
import type { Angle } from '../advisor/rules';
import { Refused } from '../business/changes';
import type { Prices } from '../business/growth';
import type { Candidate, Figures } from '../business/ranking';
import type { Index } from './db';
import { INDUSTRIES } from './industries';
import { call, note, type Source as Name } from './logs';
import { marketSymbol, place, type Market } from './markets';
import * as yahoo from './yahoo';

// --- what a search can ask for

/** The figures that a filter can use, and what each means. */
export const FIELDS = {
  market_cap: 'in the currency of the market',
  pe: 'price to earnings, last 12 months',
  pb: 'price to book',
  peg: 'P/E to expected growth. Few companies have it',
  debt_to_equity: '%: 100 is as much debt as equity',
  current_ratio: 'current assets to current liabilities',
  roe: 'return on equity, %',
  net_margin: '%',
  sales_growth: '%, last 12 months on the 12 before',
  profit_growth: '%, last 12 months on the 12 before',
  dividend_yield: '%',
  change_52w: 'price change over 52 weeks, %',
  daily_volume: 'shares a day, average of 3 months',
};
export type Field = keyof typeof FIELDS;
export const SECTORS = Object.keys(INDUSTRIES);

/** What a search asks for; a limit without a `why` is one too. */
export type Wanted = Pick<Angle, 'sectors' | 'industries'> & {
  filters: Omit<Angle['filters'][number], 'why'>[];
};

/** Throws when there is no such search. */
export function check(x: Wanted): void {
  const unknown = (some: string[], all: string[]) =>
    [...new Set(some.filter(s => !all.includes(s)))].sort().join(', ');
  const sectors = unknown(x.sectors, SECTORS);
  if (sectors) throw new Refused(`No such sector: ${sectors}. There are: ${SECTORS.join(', ')}`);
  const industries = unknown(x.industries, Object.values(INDUSTRIES).flat());
  if (industries) throw new Refused(`No such industry: ${industries}`);
  for (const f of x.filters) {
    if (!Object.hasOwn(FIELDS, f.field))
      throw new Refused(`No such filter: ${f.field}. There are: ${Object.keys(FIELDS).join(', ')}`);
    if (f.min === null && f.max === null)
      throw new Refused(`${f.field} needs a min, a max or both`);
  }
}

// --- the sources

export type Known = Figures & { currency: string };
export interface Past {
  /** adjusted for splits and dividends */
  closes: Prices;
  /** money traded on a usual day */
  turnover: number | null;
}

export interface Screener {
  name: Name;
  /** How many stocks pass a search that `check` let through, and the largest of them with their names. */
  screen: (m: Market, x: Wanted) => Promise<{ total: number; found: Map<string, string> }>;
  /** Every stock, by its symbol at the exchange, the largest first. */
  all: (m: Market) => Promise<Index[]>;
}
export interface Fundamentals {
  name: Name;
  /** Of one stock, now. */
  one: (symbol: string) => Promise<Known>;
  /** How to read each of these; one that it doesn't know is not in it. */
  many: (symbols: readonly string[]) => Promise<Map<string, () => Promise<Known>>>;
}
export interface History {
  name: Name;
  /** Two years, up to now. */
  past: (m: Market, symbol: string) => Promise<Past>;
}
interface Sources {
  screener: Screener;
  fundamentals: Fundamentals;
  history: History;
}

const YAHOO: Sources = {
  screener: yahoo.screener,
  fundamentals: yahoo.fundamentals,
  history: yahoo.history,
};
/** By the code of the market. */
const SOURCES: Record<string, Sources> = { EUR: YAHOO, GBP: YAHOO, INR: YAHOO, USD: YAHOO };
export const sourcesOf = (m: Market): Sources => SOURCES[m.code];

/** Of no single market. An index is saved in the basket under Yahoo's symbol. */
export const { rate, indexCloses } = yahoo;

// --- reading companies

/** Candidates in one scan, the largest companies first. */
export const MOST = 250;
/** Companies read side by side. */
const AT_ONCE = 6;

export type Company = Candidate & { figures: Known };

/** Of one stock as a basket calls it, now. */
export const figures = (home: Market, symbol: string): Promise<Known> =>
  sourcesOf(place(home, symbol).market).fundamentals.one(marketSymbol(home, symbol));

/**
 * Figures and past prices. Without those that the source doesn't know, or that are in another currency: London also lists
 * foreign shares, and a basket in pounds can't hold those. `done` hears how many are ready.
 */
export async function companies(
  m: Market,
  symbols: readonly string[],
  done: (ready: number) => void = () => undefined
): Promise<Company[]> {
  const { fundamentals, history } = sourcesOf(m);
  const { name } = fundamentals;
  let ready = 0;
  return call(
    name,
    `figures and 2 years of prices of ${symbols.length} stocks`,
    async () => {
      const readers = await fundamentals.many(symbols);
      const one = async (symbol: string): Promise<Company | null> => {
        try {
          const read = readers.get(symbol);
          if (!read) throw new Refused(`${name} doesn't know ${symbol}`);
          const [figures, past] = await Promise.all([
            read(),
            history.past(m, symbol).catch(() => null), // its figures are still worth something
          ]);
          if (figures.currency !== m.code) return null;
          const { closes, turnover } = past ?? { closes: new Map(), turnover: null };
          return { symbol, figures, closes, turnover, min_turnover: m.min_turnover };
        } catch (e) {
          // one stock must not lose the others
          note(name, `no figures for ${symbol}: ${(e as Error).message}`);
          return null;
        } finally {
          done(++ready);
        }
      };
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
