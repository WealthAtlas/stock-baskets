/** Alerts: looks at each basket while its markets are open and saves what is new to do. Only while the page is open. */
import { compare, type Alert } from '../business/alerts';
import { addDays } from '../business/days';
import { TO_DO } from '../business/plan';
import { planOf } from '../business/today';
import { note } from './logs';
import { notify } from './notify';
import { MARKETS, momentIn, todayIn, type Market } from './markets';
import { readPlan } from './plans';
import * as store from './store';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** After the close: free prices come late. */
const SETTLED = 30 * MINUTE;
/** A price script that gave nothing for so long is told. */
const FAILING = 24 * HOUR;
/** How often the news of a stock is tried on a day. */
const TRIES = 3;
/** The causes that ask for a trade; any other asks for a look, on a stock to trim too. */
const TRADES = ['sell', 'trim', 'more', 'buy'];
/** These are shown on the Mac too: money is lost while they wait. */
const URGENT = ['sell', 'sell_below'];

/** While one of the markets is open, and once after each close: later too, when the page was closed then. */
export function due(where: readonly Market[], last: number | null, now: number): boolean {
  if (last === null) return true;
  return where.some(m => {
    const today = todayIn(m, new Date(now));
    for (let back = 0; back < 8; back++) {
      const day = addDays(today, -back);
      const weekend = [0, 6].includes(new Date(day).getUTCDay());
      if (weekend || momentIn(m, day, m.hours[0]) > now) continue;
      const end = momentIn(m, day, m.hours[1]) + SETTLED;
      return now <= end || last < end;
    }
    return false;
  });
}

const lastLooks = async () =>
  new Map([...(await store.watched())].map(([id, at]) => [id, Date.parse(at)]));
const placesOf = (b: store.Basket) => b.markets.map(code => MARKETS[code]);

/** Every basket that is due. One that fails doesn't stop the others. */
export async function check(now = Date.now()): Promise<void> {
  const last = await lastLooks();
  for (const b of await store.baskets())
    try {
      if (due(placesOf(b), last.get(b.id) ?? null, now)) await look(b, now);
    } catch (e) {
      const response = (e as Error).stack;
      note('Alerts', `${b.name} was not looked at for alerts`, { level: 'ERROR', response });
    }
}

export async function look(b: store.Basket, now: number): Promise<void> {
  const today = todayIn(MARKETS[b.currency], new Date(now));
  const made = planOf(await readPlan(b), today);
  type Found = Pick<Alert, 'symbol' | 'cause' | 'verdict' | 'text'>;
  const found = new Map<string, Found>();
  const add = (x: Found) => found.set(`${x.symbol} ${x.cause}`, x);
  const [fetches, read] = await Promise.all([store.fetches(b.id), store.news(b.id)]);
  for (const x of made.lines)
    if (TO_DO.includes(x.verdict))
      for (const [cause, text] of x.causes)
        add({
          symbol: x.symbol,
          cause,
          verdict: TRADES.includes(cause) ? x.verdict : 'look',
          text,
        });
  for (const { symbol } of made.lines.filter(x => x.held)) {
    const got = fetches.get(symbol);
    if (got?.error && (got.at === null || now - Date.parse(got.at) > FAILING))
      add({
        symbol,
        cause: 'no_prices',
        verdict: 'look',
        text: 'Its prices could not be read for a day, so its alerts may be late',
      });
    const last = read.get(symbol);
    if (last?.error && last.tries >= TRIES)
      add({
        symbol,
        cause: 'no_news',
        verdict: 'look',
        text: `Claude could not read its news on ${last.day}. Look yourself, and see the Logs page`,
      });
  }
  // without the value of the basket there are no trims and buys at all, which doesn't mean that they are over
  const worth = made.lines.some(x => x.share_now !== null);
  const unsure = new Set(made.lines.filter(x => !worth || !x.price_known).map(x => x.symbol));
  const x = compare(await store.alerts(b.id), [...found.values()], unsure, today);
  await store.saveAlerts(b.id, x, today, new Date(now).toISOString());
  if (x.fresh.length) {
    const said = x.fresh.map(a => `${a.symbol} ${a.cause}`).join(', ');
    note('Alerts', `${b.name}: ${x.fresh.length} new: ${said}`);
    const urgent = x.fresh.filter(a => URGENT.includes(a.cause));
    if (urgent.length)
      notify(
        b.name,
        urgent.map(a => `${a.symbol}: ${a.cause === 'sell' ? 'sell. ' : ''}${a.text}`)
      );
  }
}

/** The baskets whose look was due an hour ago and has not come. */
export async function late(now = Date.now()): Promise<Set<number>> {
  const last = await lastLooks();
  const then = now - HOUR;
  const missed = (await store.baskets()).filter(b => {
    const at = last.get(b.id);
    return at !== undefined && at < then && due(placesOf(b), at, then);
  });
  return new Set(missed.map(b => b.id));
}
