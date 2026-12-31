/**
 * The news of what is held: Claude looks for each stock, when the user asks for it. What it finds can change the verdict in the
 * stock's case, never the prices to act at.
 */
import * as news from '../advisor/news';
import { put } from '../advisor/model';
import { words } from '../advisor/strategy';
import { hear, type Case } from '../business/case';
import { Refused } from '../business/changes';
import type { Day } from '../business/days';
import * as overview from '../business/overview';
import { asker } from './claude';
import { isStock } from './finder';
import type { Run } from './jobs';
import { MARKETS, place, todayIn } from './markets';
import * as store from './store';
import { catchUp } from './sync';
import * as watch from './watch';

/** The stocks in it. */
async function heldStocks(b: store.Basket): Promise<string[]> {
  const [events, prices, known] = await Promise.all([
    store.events(b.id),
    store.prices(b.id),
    store.assets(b.id),
  ]);
  const { rows } = overview.assets(events, prices, todayIn(MARKETS[b.currency]));
  return rows.map(x => x.symbol).filter(s => isStock(known.get(s)!));
}

/** Those whose news of today was not read yet, on a day on which their market is open. */
export async function unread(b: store.Basket): Promise<string[]> {
  const read = await store.news(b.id);
  return (await heldStocks(b)).filter(s => {
    const today = todayIn(place(MARKETS[b.currency], s).market);
    const open = ![0, 6].includes(new Date(today).getUTCDay());
    return open && (read.get(s)?.heard ?? '') < today;
  });
}

export async function readAll(run: Run): Promise<void> {
  const b = await store.basket(run.id);
  if (!b) throw new Refused('There is no such basket');
  const held = await heldStocks(b);
  if (!held.length) throw new Refused('No stock is held, so there is no news to read');
  run.step(`Claude reads the news of ${held.length} stocks`);
  const errors = new Map<string, string>();
  const known = await store.assets(b.id);
  const checks = held.map(symbol => ({
    symbol,
    name: known.get(symbol)!.name,
    done: false,
    verdict: '',
    summary: '',
    error: '',
  }));
  run.tell(checks);
  let ready = 0;
  await Promise.all(
    held.map(async (s, i) => {
      // saved already when the page was closed after it
      const error = await run.once(`news of ${s}`, () => readOne(run, b, s));
      if (error) errors.set(s, error);
      checks[i] = { ...checks[i], done: true, error };
      run.tell(checks);
      run.step(`Read the news of ${++ready} of ${held.length} stocks`);
    })
  );
  await watch.look(b, Date.now()); // what it found is told at once
  if (errors.size) {
    const [why] = errors.values();
    throw new Error(`The news of ${[...errors.keys()].join(', ')} could not be read. ${why}`);
  }
}

/** Returns why there is no answer, or "". */
async function readOne(run: Run, b: store.Basket, s: string): Promise<string> {
  const home = MARKETS[b.currency];
  const { market } = place(home, s);
  const day = todayIn(market);
  const before = async () => (await store.cases(b.id)).get(s) ?? null;
  const old = await before();
  const last = (await store.news(b.id)).get(s);
  const seen = [last?.heard, old?.day].filter((d): d is Day => Boolean(d)).sort();
  const known = await store.assets(b.id);
  const asked = news.prompt({
    name: `${s} (${known.get(s)!.name || 'name unknown'})`,
    market: market.market,
    today: day,
    since: seen.at(-1) ?? 'none, so take the last 7 days',
    notes: (await store.events(b.id))
      .filter(e => e.kind === 'buy' && e.symbol === s && e.note)
      .map(e => e.note),
    wrong_if: old?.wrong_if ?? '',
    known: old ? [old.summary, ...old.news] : [],
    bio: b.bio,
    strategy: words(await store.strategy(b.id)),
  });
  let said: news.Answer;
  try {
    said = await put<news.Answer>(news.QUESTION, asker(run), asked);
  } catch (e) {
    const error = (e as Error).message || String(e);
    await store.write(async () => {
      if ((await store.assets(b.id)).has(s)) await store.saveNews(b.id, s, day, null, error);
    });
    return error;
  }
  const { verdict } = said;
  await catchUp(); // what another device changed meanwhile, or saving this is a conflict
  await store.write(async () => {
    if (!(await store.assets(b.id)).has(s)) return;
    // a check or the user may have changed the case while Claude read: then that is the newer one
    if (verdict !== 'nothing' && same(await before(), old))
      await store.saveCases(b.id, new Map([[s, hear(old, { ...said, verdict }, todayIn(home))]]));
    await store.saveNews(b.id, s, day, { ...said }, '');
  });
  return '';
}
const same = (a: Case | null, b: Case | null) => JSON.stringify(a) === JSON.stringify(b);
