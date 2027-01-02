/** What the pages show of a basket: every figure they draw is worked out here. Growth is in percent. */
import { addDays, countUntil, daysBetween, inOrder, type Day } from './days';
import {
  cash,
  change,
  history,
  holding,
  parts,
  positions,
  sorted,
  START,
  TINY,
  unitsMoved,
  type Closes,
  type Event,
  type Prices,
} from './growth';

/** A price this many times the one before, or the inverse: rather a missing split than a real move. */
const JUMP = 1.7;

const less = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
const pct = (x: number | null) => (x === null ? null : x * 100);
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const firstDay = (events: readonly Event[]) => inOrder(events.map(e => e.day))[0];

/** What was put in until `day`, less what was taken out. */
export const capital = (events: readonly Event[], day: Day): number =>
  sum(
    events
      .filter(e => e.day <= day)
      .map(e => (e.kind === 'money_in' ? e.amount : e.kind === 'money_out' ? -e.amount : 0))
  );

/** `indexes` are the closes of each one it is compared with. `as_of` is the day of the oldest price used, null when a price is missing. */
export function summary(events: readonly Event[], closes: Closes, indexes: Closes, today: Day) {
  const since = events.length ? firstDay(events) : null;
  const [now] = history(events, closes, [today]);
  const days = positions(events, closes, today).map(p => p.price_day);
  const known = days.filter(d => d !== null);
  const put_in = since === null ? 0 : capital(events, today);
  const growth =
    since === null || now.unit_price === null ? null : (now.unit_price / START - 1) * 100;
  return {
    value: now.value,
    capital: put_in,
    gain: now.value === null ? null : now.value - put_in,
    cash: cash(events),
    unit_price: since === null ? null : now.unit_price,
    units: now.units,
    growth,
    index_growth: Object.fromEntries(
      [...indexes].map(([s, x]) => {
        const its = since === null ? null : pct(change(x, since, today));
        return [s, { growth: its, ahead: less(growth, its) }];
      })
    ),
    since,
    as_of: since === null || known.length < days.length ? null : (inOrder(known)[0] ?? today),
  };
}

/** What is held, the largest first, and the cash. A share is unknown while the basket's value is. */
export function assets(events: readonly Event[], closes: Closes, today: Day) {
  const total = history(events, closes, [today])[0].value;
  const share = (x: number | null) => (total && x !== null ? (x / total) * 100 : null);
  const money = cash(events);
  return {
    rows: positions(events, closes, today)
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
      .map(p => ({
        ...p,
        average_cost: p.cost / p.quantity,
        growth: pct(p.growth),
        share: share(p.value),
      })),
    cash: { value: money, share: share(money) },
  };
}

/**
 * The unit price and each index, all 100 at the start, the value and the capital, on each day that an index has a close.
 * Without one, on the days that the stocks have.
 */
export function chart(events: readonly Event[], closes: Closes, indexes: Closes, today: Day) {
  if (!events.length) return [];
  const first = firstDay(events);
  const daysOf = (x: Closes) => new Set([...x.values()].flatMap(prices => [...prices.keys()]));
  const ofIndexes = daysOf(indexes);
  const open = [...(ofIndexes.size ? ofIndexes : daysOf(closes))];
  const days = inOrder(new Set([first, today, ...open.filter(d => first <= d && d <= today)]));
  const compared = [...indexes].map(
    ([symbol, prices]) => [symbol, prices, inOrder(prices.keys())] as const
  );
  return history(events, closes, days).map(p => ({
    day: p.day,
    basket: p.unit_price,
    indexes: Object.fromEntries(
      compared.map(([symbol, prices, known]) => {
        const moved = change(prices, first, p.day, known);
        return [symbol, moved === null ? null : START * (1 + moved)];
      })
    ),
    value: p.value,
    capital: capital(events, p.day),
  }));
}

/** From the highest to the lowest after it, in percent. Null when a day is unknown: the fall could have been there. */
function worstFall(xs: readonly (number | null)[]): number | null {
  let top = START;
  let worst = 0;
  for (const x of xs) {
    if (x === null) return null;
    top = Math.max(top, x);
    worst = Math.min(worst, (x / top - 1) * 100);
  }
  return worst;
}

/** The days that the page shows apart. */
const LATELY = [30, 90] as const;

/**
 * The basket, "" for its symbol, and each index: growth in the last days and since the start, how many points the basket is ahead
 * of it in that time, and the worst fall. `rows` are those of `chart`. A time from before the start is unknown.
 */
export function track(rows: ReturnType<typeof chart>, symbols: readonly string[]) {
  if (!rows.length) return [];
  const days = rows.map(r => r.day);
  const last = days[days.length - 1];
  const starts = LATELY.map(n => countUntil(days, addDays(last, -n)) - 1);
  const line = (xs: readonly (number | null)[]) => ({
    worst_fall: worstFall(xs),
    // all start at 100: the close of the first day has the fees of its buys in it already
    growth: [...starts.map(i => xs[i] ?? null), START].map(from => {
      const to = xs[xs.length - 1];
      return from === null || to === null ? null : (to / from - 1) * 100;
    }),
  });
  const mine = line(rows.map(r => r.basket));
  return [
    { symbol: '', ...mine, ahead: mine.growth.map(() => null as number | null) },
    ...symbols.map(symbol => {
      const it = line(rows.map(r => r.indexes[symbol] ?? null));
      return { symbol, ...it, ahead: it.growth.map((x, i) => less(mine.growth[i], x)) };
    }),
  ];
}

/** Before this many days no return of a year is told: 5% in two weeks would be 250%. */
const ENOUGH_DAYS = 180;
const IN_A_YEAR = 365;

/**
 * The yearly rate at which money that came in, and went out (below 0), became `value` on `today`: the IRR, 0.1 for 10%. Null when
 * there is none, as when all was lost.
 */
export function irr(
  flows: readonly { day: Day; amount: number }[],
  value: number,
  today: Day
): number | null {
  const over = (rate: number) =>
    sum(flows.map(f => f.amount * (1 + rate) ** (daysBetween(f.day, today) / IN_A_YEAR))) - value;
  let [low, high] = [-0.9999, 100];
  if (!(over(low) < 0 && over(high) > 0)) return null;
  for (let i = 0; i < 100; i++) {
    const middle = (low + high) / 2;
    if (over(middle) < 0) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

/**
 * The IRR of the basket, "" for its symbol, and of each index, had the same money gone into it and out of it on the same days. In
 * percent, null while it is unknown or too early.
 */
export function yearly(
  events: readonly Event[],
  closes: Closes,
  indexes: Closes,
  today: Day
): Record<string, number | null> {
  const flows = events
    .filter(e => e.day <= today && (e.kind === 'money_in' || e.kind === 'money_out'))
    .map(e => ({ day: e.day, amount: e.kind === 'money_in' ? e.amount : -e.amount }));
  const early = !flows.length || daysBetween(firstDay(events), today) < ENOUGH_DAYS;
  const of = (value: number | null) =>
    early || value === null ? null : pct(irr(flows, value, today));
  const inIndex = (prices: Prices) => {
    const worth = flows.map(f => {
      const moved = change(prices, f.day, today);
      return moved === null ? null : f.amount * (1 + moved);
    });
    return worth.every(x => x !== null) ? sum(worth) : null;
  };
  return {
    '': of(history(events, closes, [today])[0].value),
    ...Object.fromEntries([...indexes].map(([s, prices]) => [s, of(inIndex(prices))])),
  };
}

/**
 * A pie: the largest first, and the smallest in one slice when there are more than `most`. Parts of one name are added up.
 * Null when a value is unknown, because then no share is known.
 */
export function slices(
  of: readonly (readonly [name: string, value: number | null])[],
  most = 8
): { name: string; value: number; share: number }[] | null {
  const total = new Map<string, number>();
  for (const [name, value] of of) {
    if (value === null) return null;
    total.set(name, (total.get(name) ?? 0) + value);
  }
  let rows = [...total].filter(([, v]) => v >= 0.01).sort((a, b) => b[1] - a[1]);
  if (rows.length > most) {
    const rest = rows.slice(most - 1);
    rows = [...rows.slice(0, most - 1), [`${rest.length} others`, sum(rest.map(([, v]) => v))]];
  }
  const whole = sum(rows.map(([, v]) => v));
  return rows.map(([name, value]) => ({ name, value, share: (value / whole) * 100 }));
}

/** A stock on each day with a price: the price in today's shares, and what was held of it at its cost and its value. */
export const stockChart = holding;

/** By event: the units to record in Wealth Atlas. Not `final` before the day's last price is known. */
export function moneyLines(events: readonly Event[], closes: Closes, today: Day) {
  const days = new Map(events.map(e => [e.id, e.day]));
  return new Map(
    [...unitsMoved(events, closes)].map(([id, units]) => [
      id,
      { units, final: days.get(id)! < today },
    ])
  );
}

/** What each asset did for the growth, sold ones too, the most helpful first. The points add up to the basket's growth. */
export function contributions(events: readonly Event[], closes: Closes, today: Day) {
  const held = new Set(positions(events, closes, today).map(p => p.symbol));
  return parts(events, closes, today)
    .map(p => ({
      symbol: p.symbol,
      gain: p.gain,
      points: p.points === null ? null : (p.points / START) * 100,
      held: held.has(p.symbol),
    }))
    .sort(
      (a, b) => Number(a.gain === null) - Number(b.gain === null) || (b.gain ?? 0) - (a.gain ?? 0)
    );
}

/** Price moves while an asset was held that look like a split nobody recorded: they would make the growth wrong. */
export function jumps(events: readonly Event[], closes: Closes) {
  const held = new Map<string, number>();
  const since = new Map<string, Day>();
  const until = new Map<string, Day>();
  for (const e of sorted(events)) {
    const had = held.get(e.symbol) ?? 0;
    if (e.kind === 'buy') {
      if (!since.has(e.symbol)) since.set(e.symbol, e.day);
      held.set(e.symbol, had + e.quantity);
      until.delete(e.symbol);
    } else if (e.kind === 'split' && held.has(e.symbol)) {
      held.set(e.symbol, had * e.quantity);
    } else if (e.kind === 'sell') {
      held.set(e.symbol, had - e.quantity);
      if (had - e.quantity < TINY) until.set(e.symbol, e.day);
    }
  }
  return [...since].flatMap(([symbol, start]) => {
    const prices = closes.get(symbol);
    if (!prices) return [];
    const all = inOrder(prices.keys());
    const end = until.get(symbol);
    const days = all.slice(0, end ? countUntil(all, end) : undefined).filter(d => d >= start);
    return days.slice(1).flatMap((day, i) => {
      const ratio = prices.get(day)! / prices.get(days[i])!;
      const split = events.some(
        e => e.kind === 'split' && e.symbol === symbol && days[i] < e.day && e.day <= day
      );
      const usual = 1 / JUMP < ratio && ratio < JUMP;
      return split || usual ? [] : [{ symbol, day, change: (ratio - 1) * 100 }];
    });
  });
}
