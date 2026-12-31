/** What to do now in one basket: puts together its events, prices, cases and limits for plan.ts, at every look. */
import { shown, type Case, type Why } from './case';
import { addDays, countUntil, inOrder, type Day } from './days';
import { TINY, type Closes, type Event } from './growth';
import { assets, summary } from './overview';
import { decide, isStale, TO_DO, type Bounds, type Plan, type Stock } from './plan';

/** A price from this many days before is not acted on: longer than a weekend with holidays. */
const OLD = 5;

export interface Told {
  symbol: string;
  cause: string;
  day: Day;
}

export interface Basket {
  events: readonly Event[];
  closes: Closes;
  /** every asset in it, held or not: symbol -> name */
  names: ReadonlyMap<string, string>;
  cases: ReadonlyMap<string, Case>;
  bounds: Bounds;
}

/** The first buy of what is held now, after the last time that all of it was sold. */
export function heldSince(events: readonly Event[]): Map<string, Day> {
  const since = new Map<string, Day>();
  const have = new Map<string, number>();
  const ordered = [...events].sort(
    (a, b) =>
      (a.day < b.day ? -1 : a.day > b.day ? 1 : 0) ||
      Number(a.kind !== 'split') - Number(b.kind !== 'split')
  );
  for (const e of ordered) {
    const had = have.get(e.symbol);
    if (e.kind === 'buy') {
      if (!since.has(e.symbol)) since.set(e.symbol, e.day);
      have.set(e.symbol, (had ?? 0) + e.quantity);
    } else if (had === undefined) continue;
    else if (e.kind === 'split') have.set(e.symbol, had * e.quantity);
    else if (e.kind === 'sell') {
      have.set(e.symbol, had - e.quantity);
      if (had - e.quantity < TINY) since.delete(e.symbol);
    }
  }
  return since;
}

export function planOf(b: Basket, today: Day): Plan {
  const since = heldSince(b.events);
  const { rows, cash } = assets(b.events, b.closes, today);
  const mine = new Map(rows.map(x => [x.symbol, x]));
  const soldOn = new Map<string, Day>();
  for (const e of b.events)
    if (e.kind === 'sell' && !mine.has(e.symbol) && e.day > (soldOn.get(e.symbol) ?? ''))
      soldOn.set(e.symbol, e.day);
  const stocks: Stock[] = [];
  for (const [symbol, name] of b.names) {
    const c = b.cases.get(symbol) ?? null;
    const sold = soldOn.get(symbol);
    // sold ones stay in the changelog; they are followed again only when a later scan picks them
    if (sold && !(c && c.day > sold)) continue;
    const prices = b.closes.get(symbol);
    const days = inOrder(prices?.keys() ?? []);
    const last = days[countUntil(days, today) - 1];
    const x = mine.get(symbol);
    const then = c ? days[countUntil(days, c.day) - 1] : undefined;
    const ratio = b.events
      .filter(e => e.kind === 'split' && e.symbol === symbol && then! < e.day && e.day <= last)
      .reduce((r, e) => r * e.quantity, 1);
    stocks.push({
      symbol,
      name,
      quantity: x?.quantity ?? 0,
      value: x?.value ?? null,
      growth: x?.growth ?? null,
      price: prices?.get(last) ?? null,
      old: last !== undefined && last < addDays(today, -OLD),
      since: since.get(symbol) ?? null,
      checked_price: then === undefined ? null : prices!.get(then)! / ratio,
      case: c,
    });
  }
  const { value } = summary(b.events, b.closes, new Map(), today);
  return decide(stocks, cash.value, value, b.bounds, today);
}

/** The plan as the pages and Claude's tools get it. `told`: the alerts that are not over, with the day of each. */
export function now(b: Basket, today: Day, told: readonly Told[] = []) {
  const made = planOf(b, today);
  /** The newest cause counts: another reason to act must not hide behind an old one. */
  const since = (symbol: string, causes: readonly Why[]): Day | null =>
    told
      .filter(a => a.symbol === symbol && causes.some(([cause]) => cause === a.cause))
      .reduce<Day | null>((last, a) => (last && last > a.day ? last : a.day), null);
  return {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- it is for the alerts
    lines: made.lines.map(({ causes, price_known, ...x }) => {
      const c = b.cases.get(x.symbol);
      return {
        ...x,
        case: c ? shown(c) : null,
        check_old: Boolean(c && isStale(c, today)),
        since: TO_DO.includes(x.verdict) ? since(x.symbol, causes) : null,
      };
    }),
    to_do: made.lines.filter(x => TO_DO.includes(x.verdict)).length,
    at_risk: made.at_risk,
    no_sell_price: made.no_sell_price,
    past_sell_price: made.past_sell_price,
  };
}
