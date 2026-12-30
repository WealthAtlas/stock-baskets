/**
 * Alerts: looks at each basket while its markets are open, saves what is new to do, and sends it to the phone with ntfy
 * (https://ntfy.sh). Only while the page is open.
 *
 * An alert is saved first and then sent, and tried again at the next look when ntfy failed. A topic of ntfy.sh is public to
 * anyone who knows its name, so the name is a random one, and a message never has an amount or a quantity in it.
 */
import { compare, type Alert } from '../business/alerts';
import { addDays } from '../business/days';
import { ORDER, TO_DO, type Verdict } from '../business/plan';
import { planOf } from '../business/today';
import { call, note } from './logs';
import { MARKETS, momentIn, todayIn, type Market } from './markets';
import { ntfy } from './net';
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
/** Bytes of a message: ntfy takes 4096 and makes a file of a longer one. */
const MOST = 3500;
/** The causes that ask for a trade; any other asks for a look, on a stock to trim too. */
const TRADES = ['sell', 'trim', 'more', 'buy'];
const SAY: Record<string, string> = {
  sell: 'Sell',
  trim: 'Trim',
  look: 'Look closer',
  more: 'Buy more',
  buy: 'Buy',
};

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

/** Every basket that is due, and then what the phone has not got yet. One that fails doesn't stop the others. */
export async function check(now = Date.now()): Promise<void> {
  const last = await lastLooks();
  for (const b of await store.baskets())
    try {
      if (due(placesOf(b), last.get(b.id) ?? null, now)) await look(b, now);
    } catch (e) {
      const response = (e as Error).stack;
      void note('Alerts', `${b.name} was not looked at for alerts`, { level: 'ERROR', response });
    }
  await sendNew();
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
    void note('Alerts', `${b.name}: ${x.fresh.length} new: ${said}`);
  }
}

/** Whether a look that was due an hour ago has not come. */
export async function late(now = Date.now()): Promise<boolean> {
  const last = await lastLooks();
  const then = now - HOUR;
  return (await store.baskets()).some(b => {
    const at = last.get(b.id);
    return at !== undefined && at < then && due(placesOf(b), at, then);
  });
}

// --- the phone

/** Where the messages go; "" when they are off. It counts only at the address where it was turned on: a restored copy sends nothing. */
export async function topic(): Promise<string> {
  const saved = (await store.setting('phone')) as { topic: string; home: string } | null;
  return saved?.home === location.origin ? saved.topic : '';
}

/** A new name each time it is turned on: who knew the old one hears nothing more. */
export function turn(on: boolean) {
  const name = Array.from(crypto.getRandomValues(new Uint8Array(18)), x =>
    x.toString(16).padStart(2, '0')
  ).join('');
  const phone = { topic: `baskets-${name}`, home: location.origin };
  return store.saveSetting('phone', on ? phone : null);
}

export const send = (to: string, title: string, message: string) =>
  call(
    'Alerts',
    `To the phone, ${title}`,
    () => ntfy(to, title, message),
    () => 'sent',
    message
  );

/** One message for each basket, with all that is still to do and not sent. */
export async function sendNew(): Promise<void> {
  const to = await topic();
  if (!to) return;
  for (const b of await store.baskets()) {
    const waiting = (await store.alerts(b.id)).filter(a => a.sent === null && a.gone === null);
    if (!waiting.length) continue;
    const names = new Map([...(await store.assets(b.id))].map(([s, a]) => [s, a.name]));
    try {
      await send(to, b.name, message(waiting, names));
    } catch {
      continue; // it is in the log, and tried again at the next look
    }
    await store.alertsSent(
      waiting.map(a => a.id),
      store.now()
    );
  }
}

/** The most urgent first. What doesn't fit is counted. */
export function message(
  alerts: readonly Pick<Alert, 'symbol' | 'verdict' | 'text'>[],
  names: ReadonlyMap<string, string>
): string {
  const lines: string[] = [];
  const at = (a: { verdict: string }) => ORDER.indexOf(a.verdict as Verdict);
  const ordered = [...alerts].sort((a, b) => at(a) - at(b));
  for (const [n, a] of ordered.entries()) {
    const why = a.text.length <= 300 ? a.text : `${a.text.slice(0, 299)}…`;
    const line = `${SAY[a.verdict]}: ${names.get(a.symbol) || a.symbol}. ${why}`;
    if (new TextEncoder().encode([...lines, line].join('\n\n')).length > MOST) {
      lines.push(`And ${ordered.length - n} more in the app`);
      break;
    }
    lines.push(line);
  }
  return lines.join('\n\n');
}
