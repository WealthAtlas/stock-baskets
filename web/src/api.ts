import { useCallback, useEffect, useRef, useState } from 'react';

export interface Country {
  code: string;
  label: string;
  currency: string;
  /** the day at the exchange */
  today: string;
}

/** A basket in the list. Growth is in percent; null is unknown. */
export interface Summary {
  id: number;
  name: string;
  country: string;
  country_label: string;
  goal: string;
  currency: string;
  index_label: string;
  value: number | null;
  units: number | null;
  unit_price: number | null;
  growth: number | null;
  index_growth: number | null;
  since: string | null;
  /** the day of the oldest price behind the value */
  as_of: string | null;
}

export interface Plan {
  reason: string;
  sell_condition: string;
  sell_below: number | null;
  sell_above: number | null;
  review_date: string | null;
}

export interface Holding extends Plan {
  symbol: string;
  name: string;
  sector: string;
  quantity: number;
  cost: number;
  value: number | null;
  growth: number | null;
  share: number | null;
  price_day: string | null;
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
  /** money in and out only: the units bought, or sold (below 0) */
  units?: number | null;
  /** false while that day's last price is not known */
  final?: boolean;
}

export interface GoalChange {
  type: 'goal';
  id: number;
  day: string;
  goal: string;
  note: string;
}

export interface Basket extends Summary {
  today: string;
  stocks: Holding[];
  /** every stock ever bought here */
  known: { symbol: string; name: string }[];
  cash: { value: number; share: number | null };
  chart: { day: string; basket: number | null; index: number | null }[];
  changelog: (BasketEvent | GoalChange)[];
  index_day: string | null;
  prices_at: string | null;
  prices_late: boolean;
}

export async function api<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', 'X-Baskets': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const { detail } = await r.json();
      // a list: the fields that the server could not read
      if (Array.isArray(detail))
        msg = detail
          .map((x: { loc: string[]; msg: string }) => `${x.loc.at(-1)}: ${x.msg}`)
          .join('. ');
      else if (detail) msg = String(detail);
    } catch {
      /* not JSON */
    }
    throw new Error(msg);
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

/** Sends what the user asked for. `post` answers null when it failed, and `err` says why. */
export function usePost() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const post = async <T>(path: string, body?: object, method = 'POST'): Promise<T | null> => {
    setBusy(true);
    setErr(null);
    try {
      return await api<T>(path, body, method);
    } catch (e) {
      setErr((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, post };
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

/** A change in percent, with its sign: +14.2% */
export const pct = (x: number | null | undefined) =>
  x == null ? '—' : `${sign(Number(x.toFixed(1)))}${Math.abs(x).toFixed(1)}%`;

/** A part of the whole: 11.2% */
export const share = (x: number | null | undefined) => (x == null ? '—' : `${x.toFixed(1)}%`);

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

/** A moment, in this Mac's time: 29 Dec, 14:05 */
export const moment = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

/** RELIANCE.NS -> RELIANCE */
export const ticker = (symbol: string) => symbol.replace(/\.NS$/, '');
