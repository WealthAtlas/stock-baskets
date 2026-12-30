/** Which of the things to do are new, so that the user is told of each once and not at every look. */
import type { Day } from './days';

export interface Alert {
  id: number;
  basket_id: number;
  symbol: string;
  /** see `Line.causes` in plan.ts */
  cause: string;
  /** what to do, see `ORDER` in plan.ts */
  verdict: string;
  /** why */
  text: string;
  at: string;
  /** the day on which the cause was over */
  gone: Day | null;
  /** to the phone */
  sent: string | null;
}

type Found = Pick<Alert, 'symbol' | 'cause'>;
const key = (x: Found) => JSON.stringify([x.symbol, x.cause]);

/**
 * The new ones, and the ids of those that are back and of those that are over.
 *
 * A price that goes to and fro over a line is one alert a day: what comes back on the day it went is the same one.
 * `unsure`: stocks without a price to act on. What was said of them stays, or it would be said again when the price is back.
 */
export function compare<T extends Found>(
  saved: readonly Alert[],
  now: readonly T[],
  unsure: ReadonlySet<string>,
  today: Day
): { fresh: T[]; back: number[]; over: number[] } {
  const last = new Map(saved.map(a => [key(a), a])); // the later ones are last
  const there = new Set(now.map(key));
  const before = now.map(x => ({ x, a: last.get(key(x)) }));
  return {
    fresh: before.filter(({ a }) => !a || (a.gone !== null && a.gone < today)).map(({ x }) => x),
    back: before.flatMap(({ a }) => (a?.gone === today ? [a.id] : [])),
    over: [...last]
      .filter(([k, a]) => a.gone === null && !there.has(k) && !unsure.has(a.symbol))
      .map(([, a]) => a.id),
  };
}
