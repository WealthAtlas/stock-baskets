import { useCallback, useEffect, useRef, useState } from 'react';
import { logProblem, sendProblems } from './log';

export interface Currency {
  code: string;
  label: string;
  /** what a new basket in it buys in, and is compared with, until the user chooses */
  markets: string[];
  index: Found;
}

/** Where a basket can buy. Its code is its currency. */
export interface Market {
  code: string;
  market: string;
  /** offered first when choosing what to compare with */
  indexes: Found[];
}

/** An index, stock or fund that a basket is compared with, over the same time. */
export interface Compared {
  /** Yahoo's */
  symbol: string;
  name: string;
  growth: number | null;
  /** of its last price */
  day: string | null;
  error: string;
}

/** A basket in the list. Growth is in percent; null is unknown. */
export interface Summary {
  id: number;
  name: string;
  currency: string;
  bio: string;
  /** where it buys: the codes of the markets */
  markets: string[];
  /** in the user's order; can be none */
  indexes: Compared[];
  value: number | null;
  /** what was put in, less what was taken out */
  capital: number;
  /** the part of it that is not invested, with the proceeds of sales and dividends */
  cash: number;
  /** value less capital */
  gain: number | null;
  units: number | null;
  unit_price: number | null;
  growth: number | null;
  since: string | null;
  /** the day of the oldest price behind the value */
  as_of: string | null;
}

export interface Asset {
  symbol: string;
  name: string;
  kind: string;
  /** JavaScript that gives the prices; empty when they are only uploaded */
  script: string;
  /** of its market; its price is in the basket's */
  currency: string;
  price: number | null;
  price_day: string | null;
  /** much older than the prices of the others */
  price_old: boolean;
  prices_error: string;
  prices_late: boolean;
}

export interface Holding extends Asset {
  quantity: number;
  cost: number;
  average_cost: number;
  value: number | null;
  growth: number | null;
  share: number | null;
}

/** A part of a pie. */
export interface Slice {
  name: string;
  value: number;
  share: number;
}

/** One day. The basket's unit price and its indexes all start at 100. */
export interface Day {
  day: string;
  basket: number | null;
  /** by their symbol */
  indexes: Record<string, number | null>;
  value: number | null;
  capital: number;
}

/** A basket on the dashboard. */
export interface OnDashboard extends Summary {
  chart: Day[];
}

/** A stock on one day: the price in today's shares; cost and value are null while none is held. */
export interface StockDay {
  day: string;
  price: number;
  cost: number | null;
  value: number | null;
}

/** What an asset did for the basket. The points add up to the basket's growth. */
export interface Contribution {
  symbol: string;
  name: string;
  gain: number | null;
  points: number | null;
  held: boolean;
}

export type Kind = 'money_in' | 'money_out' | 'buy' | 'sell' | 'dividend' | 'split';

export interface BasketEvent {
  type: 'event';
  id: number;
  day: string;
  kind: Kind;
  amount: number;
  symbol: string;
  quantity: number;
  note: string;
  /** a split that the price script told of */
  by_script: boolean;
  /** money in and out only: the units bought, or sold (below 0) */
  units?: number | null;
  /** false while that day's last price is not known */
  final?: boolean;
}

export interface BioChange {
  type: 'bio';
  id: number;
  day: string;
  bio: string;
  note: string;
}

export interface Basket extends Summary {
  today: string;
  assets: Holding[];
  /** added but not held: never bought, or sold */
  others: (Asset & { sold: boolean })[];
  cash_share: number | null;
  contributions: Contribution[];
  /** price moves that look like a split nobody recorded */
  jumps: { symbol: string; day: string; change: number }[];
  allocation: Slice[] | null;
  chart: Day[];
  changelog: (BasketEvent | BioChange)[];
}

/** A stock of a market, to choose from. */
export interface Found {
  symbol: string;
  name: string;
  /** of its market */
  currency?: string;
  market?: string;
}

/** One search of a scan. A stock in one of the sectors, or one of the industries, passes; both empty: all. */
export interface Angle {
  name: string;
  why: string;
  filters: { field: string; min: number | null; max: number | null; why: string }[];
  sectors: string[];
  industries: string[];
}

/** What a scan of the market looks for. The limits are in percent of the basket. */
export interface Rules {
  /** Claude sets the searches from the bio; false when it is the user's own, one */
  from_bio: boolean;
  angles: Angle[];
  stocks: number;
  max_share: number;
  max_sector: number;
  min_cash: number;
  /** what the bio asks and no filter can check */
  not_covered: string[];
}

/** What Claude found on the web about one stock, or why not. */
interface Looked {
  opinion: {
    news: string[];
    /** only of a stock that is not held */
    for_it?: string[];
    against_it?: string[];
    sources: string[];
    /** the first three of a stock that could be bought, the others of one that is held */
    verdict: 'fits' | 'wait' | 'skip' | 'stands' | 'unclear' | 'broken';
    summary: string;
  } | null;
  opinion_error: string;
  /** the names of the searches that found it */
  angles: string[];
}

/** One stock of a scan. Scores go from 0 to 100; null is unknown. */
export interface Scanned extends Looked {
  symbol: string;
  name: string;
  sector: string;
  scores: Record<string, number | null>;
  score: number | null;
  why_not: string;
}

export type Verdict = 'sell' | 'trim' | 'look' | 'more' | 'buy' | 'hold';

/** A stock that is held or to buy, and what to do with it. Without a known value of the basket there are no amounts. */
export interface PlanLine extends Looked {
  symbol: string;
  /** its symbol in the basket, "" when it is not held */
  held_as: string;
  name: string;
  sector: string;
  verdict: Verdict;
  reason: string;
  score: number | null;
  price: number | null;
  growth: number | null;
  share_now: number | null;
  share_after: number | null;
  quantity: number | null;
  amount: number | null;
}

/** How stable the basket is, in percent. */
export interface Stability {
  volatility: number | null;
  /** the largest, and its share */
  stock: string;
  stock_share: number | null;
  sector: string;
  sector_share: number | null;
  invested: number | null;
  cash: number | null;
}

/** Claude's advice on all of them side by side. */
export interface Comparison {
  strongest: { symbol: string; why: string }[];
  weaker: { held: string; new: string; why: string }[];
  overlaps: string[];
  disagrees: string[];
  summary: string;
}

export interface Scan {
  at: string;
  /** what it looked for */
  rules: Rules;
  /** the searches, and how many stocks passed each */
  angles: (Angle & { passed: number })[];
  /** how many companies were read */
  read: number;
  cash: number;
  /** of all buys in the plan */
  to_buy: number;
  /** how many stocks Claude looked at on the web */
  checked: number;
  /** held, without a price: then the value of the basket is unknown */
  unpriced: string[];
  /** why the companies were not compared with the bio, or "" */
  bio_error: string;
  /** in the basket, but unknown to Yahoo */
  not_compared: string[];
  /** in percent a year */
  indexes: { name: string; volatility: number | null }[];
  plan: PlanLine[];
  now: Stability;
  after: Stability;
  comparison: Comparison | null;
  comparison_error: string;
  stocks: Scanned[];
}

export interface Finder {
  rules: Rules;
  /** the figures a filter can use, and what each means */
  fields: Record<string, string>;
  sectors: string[];
  industries: string[];
  job: { running: boolean; step: string; error: string };
  scan: Scan | null;
  /** trades or money were recorded since that scan */
  stale: boolean;
  /** in the basket already */
  added: string[];
}

export interface Settings {
  /** what runs Claude, with its arguments */
  command: string;
  model: string;
  effort: string;
}

export interface SettingsPage {
  settings: Settings;
  models: string[];
  /** the folder with the data */
  home: string;
  last_copy: string | null;
}

/** An error of the server. `missing`: the capital that a buy lacks. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly missing?: number
  ) {
    super(message);
  }
}

export async function api<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const verb = method ?? (body === undefined ? 'GET' : 'POST');
  const r = await fetch(`/api${path}`, {
    method: verb,
    headers: { 'Content-Type': 'application/json', 'X-Baskets': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch((e: Error) => {
    // the app logs what reaches it; this did not
    logProblem(`${verb} ${path.split('?')[0]}: no answer from the app (${e.message})`);
    throw e;
  });
  void sendProblems();
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    let missing: number | undefined;
    try {
      const { detail, ...more } = await r.json();
      missing = more.missing;
      // a list: the fields that the server could not read
      if (Array.isArray(detail))
        msg = detail
          .map((x: { loc: string[]; msg: string }) => `${x.loc.at(-1)}: ${x.msg}`)
          .join('. ');
      else if (detail) msg = String(detail);
    } catch {
      /* not JSON */
    }
    throw new ApiError(msg, missing);
  }
  return r.json() as Promise<T>;
}

/** GET `path` now and every `ms`; `reload()` fetches again at once. */
export function usePoll<T>(path: string, ms: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wanted = useRef<string | null>(null); // a late answer for an earlier path is dropped
  const load = useCallback(async () => {
    try {
      const d = await api<T>(path);
      if (wanted.current === path) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (wanted.current === path) setError((e as Error).message);
    }
  }, [path]);
  useEffect(() => {
    wanted.current = path;
    void load();
    const id = setInterval(load, ms);
    return () => {
      wanted.current = null;
      clearInterval(id);
    };
  }, [load, path, ms]);
  return { data, error, reload: load };
}

/** Sends what the user asked for. `post` answers null when it failed, and `err` says why; `missing` is the capital a buy lacks. */
export function usePost() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [missing, setMissing] = useState<number | null>(null);
  const post = async <T>(path: string, body?: object, method = 'POST'): Promise<T | null> => {
    setBusy(true);
    setErr(null);
    setMissing(null);
    try {
      return await api<T>(path, body, method);
    } catch (e) {
      setErr((e as Error).message);
      setMissing((e as ApiError).missing ?? null);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, missing, post };
}

// --- formats: unknown is always a dash, never 0

const sign = (x: number) => (x > 0 ? '+' : x < 0 ? '−' : '');

/** Money with its currency's symbol; rupees in lakhs and crores: ₹1,24,300.00 */
export const money = (x: number | null | undefined, currency: string) =>
  x == null
    ? '—'
    : x.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-GB', {
        style: 'currency',
        currency,
        currencyDisplay: 'narrowSymbol',
      });

/** The same without decimals, for computed totals: ₹1,24,300 */
export const whole = (x: number | null | undefined, currency: string) =>
  x == null
    ? '—'
    : x.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-GB', {
        style: 'currency',
        currency,
        currencyDisplay: 'narrowSymbol',
        maximumFractionDigits: 0,
      });

/** Short, for a chart's axis only: ₹1.2L, £12.4K */
export const compact = (x: number, currency: string) =>
  x.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-GB', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    notation: 'compact',
    maximumFractionDigits: 1,
  });

/** A change in percent, with its sign: +14.2% */
export const pct = (x: number | null | undefined) =>
  x == null ? '—' : `${sign(Number(x.toFixed(1)))}${Math.abs(x).toFixed(1)}%`;

/** A part of the whole: 11.2% */
export const share = (x: number | null | undefined) => (x == null ? '—' : `${x.toFixed(1)}%`);

/** A part of the growth, in percentage points: +2.3 */
export const points = (x: number | null | undefined) => (x == null ? '—' : pct(x).replace('%', ''));

/** A score of a scan, from 0 to 100, without decimals. */
export const score = (x: number | null | undefined) => (x == null ? '—' : x.toFixed(0));

/** Shares or units: up to 4 decimals, only those needed. */
export const qty = (x: number | null | undefined) =>
  x == null ? '—' : x.toLocaleString('en-GB', { maximumFractionDigits: 4 });

/** 2026-12-29 -> 29 Dec 2026 */
export const day = (iso: string | null | undefined) =>
  iso
    ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '—';

/** The same, short enough for a chart's axis: 29 Dec 26 */
export const tick = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: '2-digit',
    timeZone: 'UTC',
  });

/** A moment, in this Mac's time: 29 Dec, 14:05 */
export const moment = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

/** RELIANCE.NS -> RELIANCE, VOD.L -> VOD */
export const ticker = (symbol: string) => symbol.replace(/\.(NS|L)$/, '');

/** What was typed, as a number for the server. It refuses what is not one; an empty field is null. */
export const num = (x: string) => (x.trim() === '' ? null : x.trim().replace(/,/g, ''));
