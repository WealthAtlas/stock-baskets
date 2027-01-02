import { useCallback, useEffect, useRef, useState } from 'react';
import { REPLACED } from './replaced';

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
  /** how many points the basket is ahead of it, below 0 for behind */
  ahead: number | null;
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
  /** stocks that need a decision or a trade */
  to_do: number;
}

/** How the basket decides. The numbers say how much each score counts, 0 to 3. */
export interface Strategy {
  text: string;
  value: number;
  quality: number;
  growth: number;
  trend: number;
}

/** The user's. In percent of the basket, except the first and the last. */
export interface Limits {
  stocks: number;
  max_share: number;
  max_sector: number;
  min_cash: number;
  part_shares: boolean;
}

type Levels = Record<'buy_at' | 'sell_below' | 'sell_above', number | null>;

/** What Claude found on one stock, and when to act. Prices are in the basket's currency, under `own` in the stock's. */
export interface Case extends Levels {
  day: string;
  verdict: Checked | '';
  summary: string;
  price_view: string;
  news: string[];
  for_it: string[];
  against_it: string[];
  sources: string[];
  /** why the last check gave no answer */
  error: string;
  /** percent of the basket that it should get */
  share: number | null;
  share_why: string;
  review: string | null;
  /** the next results, as expected on the day of the check */
  results: string | null;
  wrong_if: string;
  levels_why: string;
  /** who set the prices, the day and the share */
  by: 'you' | 'Claude';
  /** what Claude set and the app refused */
  left_out: string[];
  /** the sell price before, when it went down */
  lowered_from: number | null;
  score: number | null;
  /** value, quality, growth and trend; empty in a case from before they were kept */
  scores: Record<string, number | null>;
  currency: string;
  own: Levels;
}

export type Verdict = 'sell' | 'trim' | 'look' | 'more' | 'buy' | 'wait' | 'hold' | 'skip';

export const VERDICT: Record<Verdict, string> = {
  sell: 'Sell',
  trim: 'Trim',
  look: 'Look closer',
  more: 'Buy more',
  buy: 'Buy',
  wait: 'Wait',
  hold: 'Hold',
  skip: "Don't buy",
};

/** A stock that is held or followed, and what to do with it today. */
export interface NowLine {
  symbol: string;
  name: string;
  sector: string;
  held: boolean;
  verdict: Verdict;
  reason: string;
  price: number | null;
  growth: number | null;
  /** held for */
  days: number | null;
  share_now: number | null;
  share_after: number | null;
  quantity: number | null;
  amount: number | null;
  /** how far the price is from its sell price, percent */
  to_sell_price: number | null;
  case: Case | null;
  /** the check is too old to buy on */
  check_old: boolean;
  /** what Claude said of it beside the others; null when they were not compared */
  in_basket: {
    adds: string;
    same_risk: { symbols: string[]; why: string }[];
    stronger: { symbol: string; why: string }[];
  } | null;
  /** the day on which the newest reason to do it was seen; null when nothing happened or no look has come yet */
  since: string | null;
}

export interface Now {
  lines: NowLine[];
  /** percent of the basket lost if every held stock fell to its sell price */
  at_risk: number | null;
  /** held, and left out of that */
  no_sell_price: string[];
  /** held and under it already, left out too */
  past_sell_price: string[];
  /** Claude failed to read their news */
  no_news: { symbol: string; text: string }[];
}

export interface Job {
  running: boolean;
  step: string;
  error: string;
  /** each stock that Claude is asked about, while it runs */
  checks: JobCheck[];
}
export interface JobCheck {
  /** as the basket calls it; of a new one as the scan does */
  symbol: string;
  name: string;
  done: boolean;
  verdict: Checked | '';
  summary: string;
  error: string;
}
/** What Claude named itself in a scan. */
export interface Idea {
  /** "" when it was not found */
  symbol: string;
  name: string;
  why: string;
  source: string;
  /** why it was not read, or "" */
  left_out: string;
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
  /** Claude's daily look at the news of what is held; heard: the last day with an answer */
  news: { day: string; error: string; heard: string | null } | null;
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

/** How the basket, with "" for its symbol, or an index did: in the last 30 and 90 days, and since the start. In percent. */
export interface Track {
  symbol: string;
  growth: (number | null)[];
  /** how many points the basket is ahead of it, in the same times */
  ahead: (number | null)[];
  worst_fall: number | null;
  /** a year, by when money came and went, an index with the same money. Null too in the first 180 days */
  irr: number | null;
}

/** A basket on the dashboard. */
export interface OnDashboard extends Summary {
  chart: Day[];
  /** a look for alerts is overdue */
  late: boolean;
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

export interface StrategyChange {
  type: 'strategy';
  id: number;
  day: string;
  /** in words */
  strategy: string;
  note: string;
}

export interface Basket extends Summary {
  today: string;
  now: Now;
  /** the look for what is new to do: the last one, and whether one is overdue; tells: this device looks, so it can show notifications */
  looked: { at: string | null; late: boolean; tells: boolean };
  whole: Whole | null;
  /** held stocks whose news of today Claude did not read yet */
  news_unread: string[];
  strategy: Strategy;
  limits: Limits;
  assets: Holding[];
  /** added but not held: never bought, or sold */
  others: (Asset & { sold: boolean })[];
  cash_share: number | null;
  contributions: Contribution[];
  /** price moves that look like a split nobody recorded */
  jumps: { symbol: string; day: string; change: number }[];
  allocation: Slice[] | null;
  by_sector: Slice[] | null;
  /** of the market that each stock is bought in */
  by_currency: Slice[] | null;
  track: Track[];
  chart: Day[];
  changelog: (BasketEvent | BioChange | StrategyChange)[];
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

/** What a scan of the market looks for. */
export interface Rules {
  /** Claude sets the searches from the bio; false when it is the user's own, one */
  from_bio: boolean;
  angles: Angle[];
  /** what the bio asks and no filter can check */
  not_covered: string[];
}

/** The first three are of a stock that could be bought, the others of one that is held. */
export type Checked = 'fits' | 'wait' | 'skip' | 'stands' | 'unclear' | 'broken';

/** What Claude found on the web about one stock. */
export interface Opinion {
  verdict: Checked | '';
  summary: string;
  /** of a stock to buy: is it dear, hyped, fair or cheap, and why */
  price_view?: string;
  news: string[];
  for_it?: string[];
  against_it?: string[];
  sources: string[];
}

/** One stock of a scan. Scores go from 0 to 100; null is unknown. */
export interface Scanned {
  symbol: string;
  /** its symbol in the basket, "" when it is not there */
  own: string;
  name: string;
  sector: string;
  /** missing in a scan from before it was kept */
  industry?: string;
  price: number | null;
  /** of its price */
  currency: string;
  scores: Record<string, number | null>;
  score: number | null;
  held: boolean;
  picked: boolean;
  /** the names of the searches that found it */
  angles: string[];
  why_not: string;
  opinion: Opinion | null;
  opinion_error: string;
  /** percent of the basket that Claude gives it */
  share: number | null;
  share_why: string;
}

/** What a company does and its figures now, beside the medians of its sector in the last scan. */
export interface Company {
  at: string;
  /** who gave the figures */
  source: string;
  sector: string;
  industry: string;
  business: string;
  /** of its market cap */
  currency: string;
  results_expected: string | null;
  /** no P/E because it makes a loss */
  loss: boolean;
  figures: Record<string, number | null>;
  /** without those that too few companies have */
  medians: Record<string, number>;
  medians_at: string | null;
}

/** Claude on all of them side by side. */
export interface Comparison {
  weaker: { held: string; new: string; why: string }[];
  /** only words in one from before they were shown at each stock */
  overlaps: (string | { symbols: string[]; why: string })[];
  summary: string;
}

/** The last of these, from a scan or an analysis. */
export interface Whole {
  at: string;
  /** over a week */
  old: boolean;
  comparison: Comparison | null;
  comparison_error: string;
  /** in percent a year */
  indexes: { name: string; volatility: number | null }[];
  volatility: { now: number | null; after: number | null };
  /** when the companies were read that the scores compare with; null: never, so there are no scores */
  scored_against: string | null;
}

export interface Scan {
  at: string;
  /** what it looked for */
  rules: Rules;
  /** the searches, and how many stocks passed each */
  angles: (Angle & { passed: number })[];
  /** how many companies were read */
  read: number;
  /** how many stocks Claude looked at on the web */
  checked: number;
  /** why the companies were not compared with the bio, or "" */
  bio_error: string;
  /** figures that a market's source stopped giving, in words; not in the first scans */
  missing?: string[];
  /** not in earlier scans */
  ideas?: Idea[];
  ideas_error?: string;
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
  job: Job;
  scan: Scan | null;
  /** in the basket already */
  added: string[];
}

export interface Settings {
  /** what runs Claude Code, with its own arguments */
  command: string;
  model: string;
  effort: string;
}

/** The code that the wealth-runner asks for. `refused`: it is not the right one. */
export interface RunnerCode {
  on: boolean;
  refused: boolean;
}

/** Of the page's own database, on the disk of this Mac. */
export interface BackupState {
  /** there is no basket in this browser */
  empty: boolean;
  /** when the user last changed something */
  changed: string | null;
  backed_up: string | null;
  /** why the last try failed, or '' */
  error: string;
  runner: RunnerCode;
  /** the device with the runner does the work, not this one */
  away: boolean;
}

export interface SyncState {
  /** this build has a cloud */
  on: boolean;
  /** a device without the runner: it shows and records, the one with a runner does the rest */
  away: boolean;
  /** of the copy in the cloud, or '' when this device is not connected */
  key: string;
  at: string | null;
  /** something here is not in the cloud yet */
  unsent: boolean;
  /** both have changed: `saved` the cloud, `since` this device */
  conflict: { saved: string | null; since: string | null } | null;
  too_large: string;
  /** connected, but without the passphrase: nothing syncs */
  relink: boolean;
}

export interface SettingsPage {
  settings: Settings;
  models: string[];
  backup: Omit<BackupState, 'runner' | 'away'>;
  runner: RunnerCode;
  away: boolean;
  /** may Claude Code use the page? `said`: when it was last connected, 'refused' when the code was wrong, or '' */
  claude_code: { on: boolean; said: string };
}

/** Answered in the page itself, from its own database: `local/routes.ts`. */
export async function api<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const { answer } = await import('./local/routes');
  return answer<T>(method ?? (body === undefined ? 'GET' : 'POST'), path, body);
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
    const again = () => void load();
    window.addEventListener(REPLACED, again);
    return () => {
      wanted.current = null;
      clearInterval(id);
      window.removeEventListener(REPLACED, again);
    };
  }, [load, path, ms]);
  return { data, error, reload: load };
}

/**
 * Sends what the user asked for. `post` answers null when it failed, and `err` says why. `missing` is the capital a buy lacks.
 * `unsaved`: what is here could not be backed up before it is replaced; sent again with `anyway`, it goes on without.
 */
export function usePost() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [missing, setMissing] = useState<number | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const post = async <T>(path: string, body?: object, method = 'POST'): Promise<T | null> => {
    setBusy(true);
    setErr(null);
    setMissing(null);
    setUnsaved(false);
    try {
      return await api<T>(path, body, method);
    } catch (e) {
      setErr((e as Error).message);
      setMissing((e as { missing?: number }).missing ?? null);
      setUnsaved((e as { unsaved?: boolean }).unsaved ?? false);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, missing, unsaved, post };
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

/** Short, for a chart's axis and a market cap only: ₹1.2L, £12.4K */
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

/** A multiple, such as a P/E: 18.4 */
export const times = (x: number | null | undefined) => (x == null ? '—' : x.toFixed(1));

/** A part of the growth, in percentage points: +2.3 */
export const points = (x: number | null | undefined) => (x == null ? '—' : pct(x).replace('%', ''));

/** Against an index: 3.9 points behind */
export const against = (x: number | null) =>
  x == null ? undefined : `basket ${Math.abs(x).toFixed(1)} points ${x < 0 ? 'behind' : 'ahead'}`;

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

/** When this build was made. With the year, which `moment` leaves out. */
export const version = new Date(__BUILT_AT__).toLocaleString('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

/** RELIANCE.NS -> RELIANCE, VOD.L -> VOD */
export const ticker = (symbol: string) => symbol.replace(/\.(NS|L)$/, '');

/** What was typed, as a number for a route. It refuses what is not one; an empty field is null. */
export const num = (x: string) => (x.trim() === '' ? null : x.trim().replace(/,/g, ''));
