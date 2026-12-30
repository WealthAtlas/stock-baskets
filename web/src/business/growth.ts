/**
 * Holdings, value and growth, worked out from a basket's events and the closes. Nothing here is stored.
 *
 * A basket has units, like a fund. Money in buys units and money out sells them at the unit price of that day; trades and
 * dividends leave the number of units alone. So the unit price shows how the stocks did, whatever money came and went.
 *
 * Prices are as traded on their day and never change afterwards, so the value on a day is the quantity held x the price of
 * that day. Only a price from before a split, used on or after the day of the split, is divided by its ratio.
 */
import { countUntil, inOrder, type Day } from './days';

export type Kind = 'money_in' | 'money_out' | 'buy' | 'sell' | 'dividend' | 'split';
/** day -> price */
export type Prices = ReadonlyMap<Day, number>;
/** symbol -> its prices as traded, adjusted for nothing */
export type Closes = ReadonlyMap<string, Prices>;

/** The first unit price. */
export const START = 100;
/** Less than this is a rounding rest: no shares, no money, no units. */
export const TINY = 1e-6;

export interface Event {
  id: number;
  day: Day;
  kind: Kind;
  /** the total in the basket's currency, fees included */
  amount: number;
  symbol: string;
  /** of a split: its ratio, 2 for 2-for-1 */
  quantity: number;
  note: string;
}

/** A basket at the end of a day. Null is unknown: a held stock without any close. */
export interface Point {
  day: Day;
  value: number | null;
  units: number | null;
  unit_price: number | null;
}

export interface Position {
  symbol: string;
  quantity: number;
  /** the average cost of what is still held */
  cost: number;
  value: number | null;
  /** 0.1 is +10% */
  growth: number | null;
  /** the day of the close behind `value` */
  price_day: Day | null;
}

/** What one asset, held or sold, did for the basket. The gains add up to value less capital, the points to the growth. */
export interface Part {
  symbol: string;
  /** value now + sold for + dividends - paid */
  gain: number | null;
  /** of the unit price: the basket grew by this many of its first 100 */
  points: number | null;
}

/** One asset at the end of a day. */
export interface Held {
  day: Day;
  /** in today's shares: divided by every split since, so that a split is not a fall */
  price: number;
  cost: number | null;
  value: number | null;
}

/** On one day: a split is before trades, and money comes in before it is spent. Otherwise as recorded. */
const place = (e: Event) => (e.kind === 'split' ? 0 : e.kind === 'money_in' ? 1 : 2);

export const sorted = (events: readonly Event[]): Event[] =>
  [...events].sort(
    (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0) || place(a) - place(b) || a.id - b.id
  );

/** Cash and shares after some events. */
export class Book {
  cash = 0;
  held = new Map<string, number>();
  cost = new Map<string, number>();

  add(e: Event): void {
    const had = this.held.get(e.symbol) ?? 0;
    const paid = this.cost.get(e.symbol) ?? 0;
    switch (e.kind) {
      case 'money_in':
      case 'dividend':
        this.cash += e.amount;
        break;
      case 'money_out':
        this.cash -= e.amount;
        break;
      case 'split':
        if (this.held.has(e.symbol)) this.held.set(e.symbol, had * e.quantity);
        break;
      case 'buy':
        this.cash -= e.amount;
        this.held.set(e.symbol, had + e.quantity);
        this.cost.set(e.symbol, paid + e.amount);
        break;
      case 'sell': {
        this.cash += e.amount;
        const left = had - e.quantity;
        if (left < TINY) {
          this.held.delete(e.symbol);
          this.cost.delete(e.symbol);
        } else {
          this.held.set(e.symbol, left);
          this.cost.set(e.symbol, paid * (left / had));
        }
      }
    }
  }
}

/** Looks up prices for one basket. */
class Quotes {
  private readonly days: Map<string, Day[]>;
  private readonly splits: Event[];

  constructor(
    events: readonly Event[],
    private readonly closes: Closes
  ) {
    this.days = new Map([...closes].map(([symbol, prices]) => [symbol, inOrder(prices.keys())]));
    this.splits = events.filter(e => e.kind === 'split');
  }

  /** The last close, on `day` or before it. */
  last(symbol: string, day: Day): { day: Day; price: number } | null {
    const days = this.days.get(symbol) ?? [];
    const n = countUntil(days, day);
    return n ? { day: days[n - 1], price: this.closes.get(symbol)!.get(days[n - 1])! } : null;
  }

  /** What one share of `from` became by the end of `until`. */
  ratio(symbol: string, from: Day, until: Day): number {
    return this.splits
      .filter(s => s.symbol === symbol && from < s.day && s.day <= until)
      .reduce((ratio, s) => ratio * s.quantity, 1);
  }

  worth(symbol: string, quantity: number, day: Day): number | null {
    const at = this.last(symbol, day);
    // the price can be from before a split
    return at && (quantity / this.ratio(symbol, at.day, day)) * at.price;
  }

  value(book: Book, day: Day): number | null {
    let total = book.cash;
    for (const [symbol, quantity] of book.held) {
      const worth = this.worth(symbol, quantity, day);
      if (worth === null) return null;
      total += worth;
    }
    return total;
  }
}

/** The basket as units. `units` is null once money moved on a day when the value was unknown. */
class Fund {
  readonly book = new Book();
  units: number | null = 0;
  /** by asset: its worth when last looked at, plus what was bought since, less what came out. Null is unknown */
  readonly base = new Map<string, number | null>();
  readonly points = new Map<string, number | null>();
  /** the last known unit price: what new money pays when there are no units */
  private lastPrice = START;

  constructor(private readonly quotes: Quotes) {}

  /** The value and the unit price at the close of `day`. */
  at(day: Day): { value: number | null; price: number | null } {
    const value = this.quotes.value(this.book, day);
    if (value === null || this.units === null) return { value, price: null };
    if (this.units) this.lastPrice = value / this.units;
    return { value, price: this.lastPrice };
  }

  /**
   * Gives each asset its part of the move in the unit price since the last time. Exact while the units stay the same, so it
   * is done before they change.
   */
  shareOut(day: Day): void {
    for (const [symbol, base] of this.base) {
      const quantity = this.book.held.get(symbol);
      const worth = quantity ? this.quotes.worth(symbol, quantity, day) : 0;
      const points = this.points.get(symbol) ?? null;
      if (points === null || worth === null || base === null || this.units === null)
        this.points.set(symbol, null);
      else if (this.units) this.points.set(symbol, points + (worth - base) / this.units);
      this.base.set(symbol, worth);
    }
  }

  /** Money into an asset, or out of it (below 0). */
  private flow(symbol: string, amount: number): void {
    if (!this.base.has(symbol)) {
      this.base.set(symbol, 0);
      this.points.set(symbol, 0);
    }
    const base = this.base.get(symbol) ?? null;
    this.base.set(symbol, base === null ? null : base + amount);
  }

  /** Takes the event in. Returns the units it bought, or sold (below 0); null if unknown. */
  add(e: Event): number | null {
    let moved: number | null = 0;
    if (e.kind === 'money_in' || e.kind === 'money_out') {
      this.shareOut(e.day);
      const { price } = this.at(e.day);
      moved = price === null ? null : (e.kind === 'money_in' ? e.amount : -e.amount) / price;
    } else if (e.kind === 'dividend' && this.units === 0) {
      // paid out after everything was withdrawn: it is money coming in, or it would belong to nobody
      moved = e.amount / this.lastPrice;
    } else if (e.kind !== 'split') {
      this.flow(e.symbol, e.kind === 'buy' ? e.amount : -e.amount);
    }
    this.book.add(e);
    this.units = this.units === null || moved === null ? null : this.units + moved;
    if (this.units !== null && this.units < TINY) this.units = 0;
    // nothing is left, so this is known again
    if (!this.book.held.size && Math.abs(this.book.cash) < TINY) this.units = 0;
    return moved;
  }
}

export function cash(events: readonly Event[]): number {
  const book = new Book();
  for (const e of sorted(events)) book.add(e);
  return book.cash;
}

/** The basket at the close of each of `days`, which are in order. */
export function history(events: readonly Event[], closes: Closes, days: readonly Day[]): Point[] {
  const fund = new Fund(new Quotes(events, closes));
  const all = sorted(events);
  let next = 0;
  return days.map(day => {
    while (next < all.length && all[next].day <= day) fund.add(all[next++]);
    const { value, price } = fund.at(day);
    return { day, value, units: fund.units, unit_price: price };
  });
}

/** The units each money in bought and each money out sold (below 0), by event id: what to type into Wealth Atlas. */
export function unitsMoved(events: readonly Event[], closes: Closes): Map<number, number | null> {
  const fund = new Fund(new Quotes(events, closes));
  const out = new Map<number, number | null>();
  for (const e of sorted(events)) {
    const moved = fund.add(e);
    if (e.kind === 'money_in' || e.kind === 'money_out') out.set(e.id, moved);
  }
  return out;
}

export function positions(events: readonly Event[], closes: Closes, today: Day): Position[] {
  const book = new Book();
  const quotes = new Quotes(events, closes);
  for (const e of sorted(events)) if (e.day <= today) book.add(e);
  return [...book.held].map(([symbol, quantity]) => {
    const cost = book.cost.get(symbol)!;
    const value = quotes.worth(symbol, quantity, today);
    const growth = value === null ? null : value / cost - 1;
    const price_day = quotes.last(symbol, today)?.day ?? null;
    return { symbol, quantity, cost, value, growth, price_day };
  });
}

/** One asset on each day it has a price, and today. Cost and value are null while nothing is held. */
export function holding(
  events: readonly Event[],
  closes: Closes,
  symbol: string,
  today: Day
): Held[] {
  const book = new Book();
  const quotes = new Quotes(events, closes);
  const all = sorted(events);
  const known = [...(closes.get(symbol)?.keys() ?? [])].filter(d => d <= today);
  if (!known.length) return [];
  let next = 0;
  return inOrder(new Set([...known, today])).map(day => {
    while (next < all.length && all[next].day <= day) book.add(all[next++]);
    const at = quotes.last(symbol, day)!;
    const quantity = book.held.get(symbol);
    return {
      day,
      price: at.price / quotes.ratio(symbol, at.day, today),
      cost: book.cost.get(symbol) ?? null,
      value: quantity ? quotes.worth(symbol, quantity, day) : null,
    };
  });
}

/** Every asset ever bought, in the order of the first buy. */
export function parts(events: readonly Event[], closes: Closes, today: Day): Part[] {
  const fund = new Fund(new Quotes(events, closes));
  const flows = new Map<string, number>();
  for (const e of sorted(events)) {
    fund.add(e);
    const before = flows.get(e.symbol) ?? 0;
    if (e.kind === 'buy') flows.set(e.symbol, before - e.amount);
    else if (e.kind === 'sell' || e.kind === 'dividend') flows.set(e.symbol, before + e.amount);
  }
  fund.shareOut(today);
  return [...flows].map(([symbol, flow]) => {
    const worth = fund.base.get(symbol) ?? null;
    return {
      symbol,
      gain: worth === null ? null : worth + flow,
      points: fund.points.get(symbol) ?? null,
    };
  });
}

/**
 * How much an index moved, 0.1 for +10%, from its close on `since` (or the last before it). Null if unknown.
 * `days`: those of `prices` in order, for who asks more than once.
 */
export function change(
  prices: Prices,
  since: Day,
  until: Day,
  days: readonly Day[] = inOrder(prices.keys())
): number | null {
  const a = countUntil(days, since);
  const b = countUntil(days, until);
  return a ? prices.get(days[b - 1])! / prices.get(days[a - 1])! - 1 : null;
}
