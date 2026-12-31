/**
 * Saving and reading. Every change is one transaction, checked against all the basket's events before it is saved.
 *
 * A price is kept as traded on its day. Once the day is over it never changes, except by the user's hand. A split that a script
 * tells of is kept with the prices and put among a basket's events when these are read; one that the user recorded is an event
 * like any other.
 */
import { COUNTS, type Strategy } from '../advisor/strategy';
import type { Alert } from '../business/alerts';
import { afterSplits, readCase, type Case } from '../business/case';
import { CENT, check, missingCash, Refused, Short } from '../business/changes';
import { addDays, daysBetween, type Day } from '../business/days';
import type { Event, Kind } from '../business/growth';
import {
  db,
  KEPT,
  OF_BASKET,
  OF_JOB,
  type AssetRow,
  type EventRow,
  type Index,
  type NewsRow,
  type Saved,
  type SavedPrice,
} from './db';
import { indexScript, MARKETS } from './markets';
import { sync } from './sync';

/** Prices from this many days before the first event: that day may be a holiday. */
const MARGIN = 10;
/** A script's split this many days or fewer from one recorded by hand is the same one. */
const SAME_SPLIT = 7;
const NO_STRATEGY: Strategy = { text: '', value: 1, quality: 1, growth: 1, trend: 1 };

export type Asset = Pick<AssetRow, 'symbol' | 'name' | 'kind' | 'script'>;
export interface Basket {
  id: number;
  name: string;
  currency: string;
  markets: string[];
  bio: string;
  indexes: Index[];
}
/** Prices to keep up to date: an asset's, or an index's (basket 0). */
export interface Source {
  basket_id: number;
  symbol: string;
  script: string;
  currency: string;
  /** the first day needed */
  needed: Day;
  /** the first day ever asked for */
  asked_from: Day | null;
  /** the last past day with a price from the script */
  last: Day | null;
}

export const now = () => new Date().toISOString();

/** All of `change` is saved, or nothing when anything in it throws. `changed`: something that the next backup and the other devices have to have. */
export async function write<T>(change: () => Promise<T>, changed = true): Promise<T> {
  const out = await db.transaction(
    'rw',
    [...[...KEPT, ...OF_JOB].map(t => db.table(t)), db.notes],
    async () => {
      const x = await change();
      if (changed) {
        await db.notes.put({ name: 'changed', value: now() });
        sync.markChanged(); // in the transaction: else a pull could erase the change
      }
      return x;
    }
  );
  if (changed) sync.schedulePush();
  return out;
}

// --- baskets

export async function baskets(): Promise<Basket[]> {
  const rows = await db.baskets.orderBy('id').toArray();
  return Promise.all(
    rows.map(async b => ({ ...b, bio: (await bios(b.id)).at(-1)?.bio ?? '' }) satisfies Basket)
  );
}

export async function basket(id: number): Promise<Basket | null> {
  const b = await db.baskets.get(id);
  return b ? { ...b, bio: (await bios(id)).at(-1)?.bio ?? '' } : null;
}

function named(name: string): string {
  if (!name.trim()) throw new Refused('The basket needs a name');
  return name.trim();
}

/** `indexes`: none is []; null is what the currency starts with, as no markets are. */
export const createBasket = (
  x: { name: string; currency: string; bio: string; markets: string[]; indexes: Index[] | null },
  today: Day
) =>
  write(async () => {
    const home = MARKETS[x.currency];
    const [[symbol, name]] = Object.entries(home.indexes);
    const id = await db.baskets.add({
      name: named(x.name),
      currency: x.currency,
      markets: x.markets.length ? x.markets : [...home.start_with],
      indexes: x.indexes ?? [{ symbol, name }],
    });
    await db.bios.add({ basket_id: id, day: today, bio: x.bio.trim(), note: '' });
    return id;
  });

/** A new bio is added to the earlier ones, with why it changed. Markets and indexes stay when they are not given. */
export const changeBasket = (
  id: number,
  x: { name: string; bio: string; note: string; markets: string[]; indexes: Index[] | null },
  today: Day
) =>
  write(async () => {
    await db.baskets.update(id, {
      name: named(x.name),
      ...(x.markets.length ? { markets: x.markets } : {}),
      ...(x.indexes ? { indexes: x.indexes } : {}),
    });
    const bio = x.bio.trim();
    if ((await bios(id)).at(-1)?.bio !== bio)
      await db.bios.add({ basket_id: id, day: today, bio, note: x.note.trim() });
  });

/** With everything in it. */
export const deleteBasket = (id: number) =>
  write(async () => {
    for (const table of [...OF_BASKET, ...OF_JOB])
      await db.table(table).where('basket_id').equals(id).delete();
    await db.baskets.delete(id);
  });

/** Every version, the first one first. */
export const bios = (basketId: number) => db.bios.where('basket_id').equals(basketId).sortBy('id');
export const strategies = (basketId: number) =>
  db.strategies.where('basket_id').equals(basketId).sortBy('id');

/** How it decides. Until the user saves one, all scores count the same. */
export const strategy = async (basketId: number): Promise<Strategy> =>
  (await strategies(basketId)).at(-1)?.strategy ?? NO_STRATEGY;

/** The words are added to the earlier ones, with why they changed; the rules take the place of the earlier. */
export const saveStrategy = (
  basketId: number,
  how: Strategy,
  rules: Record<string, unknown>,
  note: string,
  today: Day
) =>
  write(async () => {
    await db.rules.put({ basket_id: basketId, rules });
    const old = await strategy(basketId);
    if ((['text', ...COUNTS] as const).some(k => old[k] !== how[k]))
      await db.strategies.add({
        basket_id: basketId,
        day: today,
        strategy: how,
        note: note.trim(),
      });
  });

/** What a scan looks for and the user's limits, as saved. */
export const rules = async (basketId: number) => (await db.rules.get(basketId))?.rules ?? {};

export const saveRules = (basketId: number, rules: object) =>
  write(() => db.rules.put({ basket_id: basketId, rules: { ...rules } }));

// --- cases

/** The last one of each stock, by its symbol in the basket. A split since then is in its prices. */
export async function cases(basketId: number): Promise<Map<string, Case>> {
  const rows = await db.cases.where('basket_id').equals(basketId).sortBy('id');
  const out = new Map(rows.map(r => [r.symbol, readCase({ ...r.content })]));
  for (const e of await events(basketId)) {
    const c = out.get(e.symbol);
    if (e.kind === 'split' && c && e.day > c.day) out.set(e.symbol, afterSplits(c, e.quantity));
  }
  return out;
}

export const saveCases = (basketId: number, some: ReadonlyMap<string, Case>) =>
  write(() =>
    db.cases.bulkAdd(
      [...some].map(([symbol, content]) => ({ basket_id: basketId, symbol, content }))
    )
  );

// --- events

/** All events, with the splits that the scripts told of. The id of such a split is below 0. */
export async function events(basketId: number): Promise<Event[]> {
  const rows = await db.events.where('basket_id').equals(basketId).sortBy('id');
  const told = await db.splits.where('basket_id').equals(basketId).sortBy('day');
  const byHand = rows.filter(e => e.kind === 'split');
  return [
    ...rows.map(({ id, day, kind, amount, symbol, quantity, note }) => ({
      id,
      day,
      kind,
      amount,
      symbol,
      quantity,
      note,
    })),
    ...told
      .filter(s => !byHand.some(e => e.symbol === s.symbol && sameTime(e.day, s.day)))
      .map(s => ({
        id: -s.id,
        day: s.day,
        kind: 'split' as const,
        amount: 0,
        symbol: s.symbol,
        quantity: s.ratio,
        note: '',
      })),
  ];
}
const sameTime = (a: Day, b: Day) => Math.abs(daysBetween(a, b)) <= SAME_SPLIT;

type NewEvent = Omit<EventRow, 'id' | 'for_buy' | 'basket_id'>;

const insert = (basketId: number, e: NewEvent, forBuy: number | null = null) =>
  db.events.add({ ...e, note: e.note.trim(), basket_id: basketId, for_buy: forBuy });

async function one(basketId: number, id: number): Promise<EventRow> {
  const found = await db.events.get(id);
  if (found?.basket_id !== basketId) throw new Refused('There is no such entry to change');
  return found;
}

/** Adds the capital that this buy lacks, in the place of what was added with it before. Returns how much. */
async function pay(basketId: number, buyId: number): Promise<number> {
  await db.events.where('for_buy').equals(buyId).delete();
  const buy = await one(basketId, buyId);
  const missing = missingCash(await events(basketId), buy);
  if (missing)
    await insert(
      basketId,
      { day: buy.day, kind: 'money_in', amount: missing, symbol: '', quantity: 0, note: '' },
      buyId
    );
  return missing;
}

/**
 * Throws `Short` when the cash is not enough, unless `addCapital`: then the missing capital is added with it.
 * `asset` is put into the basket with the buy, if it is not there yet.
 */
export const recordBuy = (
  basketId: number,
  e: Omit<NewEvent, 'kind'>,
  today: Day,
  addCapital: boolean,
  asset: Asset | null
) =>
  write(async () => {
    if (asset && !(await find(basketId, e.symbol))) await putAsset(basketId, asset, today);
    const id = await insert(basketId, { ...e, kind: 'buy' });
    await known(basketId, e.symbol);
    const missing = await pay(basketId, id);
    check(await events(basketId), today);
    if (missing && !addCapital) throw new Short(missing, e.day);
    return id;
  });

/** Any event but a buy. */
export const record = (
  basketId: number,
  e: NewEvent & { kind: Exclude<Kind, 'buy'> },
  today: Day
) =>
  write(async () => {
    const same = (x: Event) =>
      x.kind === 'split' && x.symbol === e.symbol && sameTime(x.day, e.day);
    if (e.kind === 'split' && (await events(basketId)).some(same))
      throw new Refused(`A split of ${e.symbol} around that day is already there`);
    const id = await insert(basketId, e);
    check(await events(basketId), today);
    return id;
  });

/** Corrects a mistake. Capital that was added with a buy shrinks with it, and grows only with `addCapital`. */
export const editEvent = (
  basketId: number,
  id: number,
  x: { day: Day; quantity: number; amount: number; note: string },
  today: Day,
  addCapital: boolean
) =>
  write(async () => {
    const old = await one(basketId, id);
    const added = await db.events.where('for_buy').equals(id).toArray();
    const had = added.reduce((a, e) => a + e.amount, 0);
    await db.events.update(id, { ...x, note: x.note.trim(), for_buy: null });
    const missing = old.kind === 'buy' ? await pay(basketId, id) : 0;
    check(await events(basketId), today);
    if (missing > had + CENT && !addCapital) throw new Short(missing - had, x.day);
    return old.symbol;
  });

/** Takes the event out, and the capital that was added with it. */
export const deleteEvent = (basketId: number, id: number, today: Day) =>
  write(async () => {
    await one(basketId, id);
    await db.events.where('for_buy').equals(id).delete();
    await db.events.delete(id);
    check(await events(basketId), today);
  });

// --- assets

const find = (basketId: number, symbol: string) =>
  db.assets.where('[basket_id+symbol]').equals([basketId, symbol]).first();

async function known(basketId: number, symbol: string): Promise<AssetRow> {
  const found = await find(basketId, symbol);
  if (!found) throw new Refused(`${symbol || 'The asset'} is not in this basket. Add it first`);
  return found;
}

async function putAsset(basketId: number, a: Asset, added: Day): Promise<void> {
  if (!a.symbol) throw new Refused('The asset needs a symbol');
  await db.assets.add({
    basket_id: basketId,
    symbol: a.symbol,
    name: a.name.trim(),
    kind: a.kind.trim() || 'Other',
    script: a.script.trim(),
    added,
  });
}

/** By symbol, in the order in which they were added. */
export async function assets(basketId: number): Promise<Map<string, Asset>> {
  const rows = await db.assets.where('basket_id').equals(basketId).sortBy('id');
  return new Map(
    rows.map(({ symbol, name, kind, script }) => [symbol, { symbol, name, kind, script }])
  );
}

export const addAsset = (basketId: number, a: Asset, today: Day) =>
  write(async () => {
    if (await find(basketId, a.symbol)) throw new Refused(`${a.symbol} is already in this basket`);
    await putAsset(basketId, a, today);
  });

/** A new script is asked for every day still missing. The prices already saved stay. */
export const changeAsset = (
  basketId: number,
  symbol: string,
  x: { name: string; script: string }
) =>
  write(async () => {
    const old = await known(basketId, symbol);
    const script = x.script.trim();
    await db.assets.update(old.id, { name: x.name.trim(), script });
    if (old.script !== script) await db.fetches.delete([basketId, symbol]);
    return old.script !== script;
  });

/** Only one that was never bought: the changelog needs the others. */
export const deleteAsset = (basketId: number, symbol: string) =>
  write(async () => {
    const { id } = await known(basketId, symbol);
    const mine = <T extends { symbol: string }>(x: T) => x.symbol === symbol;
    if (await db.events.where('basket_id').equals(basketId).filter(mine).count())
      throw new Refused(
        `${symbol} is in the changelog, so it can't be removed. Record a sale instead`
      );
    await db.assets.delete(id);
    for (const table of ['prices', 'splits', 'fetches', 'cases', 'news'] as const)
      await db.table(table).where('basket_id').equals(basketId).filter(mine).delete();
  });

// --- prices

/** Under what the prices of an index are kept. Two baskets can have the same one in different currencies. */
export const indexKey = (symbol: string, currency: string) => `${symbol} ${currency}`;

const least = (days: Day[]) => days.reduce((a, b) => (b < a ? b : a));

/** Every asset with a script, and what every basket in use is compared with. */
export async function sources(): Promise<Source[]> {
  return db.transaction(
    'r',
    KEPT.map(t => db.table(t)),
    async () => {
      const out: Omit<Source, 'asked_from' | 'last'>[] = [];
      const compared = new Map<string, (typeof out)[number]>();
      for (const b of await db.baskets.toArray()) {
        const all = await db.events.where('basket_id').equals(b.id).toArray();
        for (const a of await db.assets.where('basket_id').equals(b.id).toArray()) {
          if (!a.script) continue;
          const days = all.filter(e => e.symbol === a.symbol).map(e => e.day);
          out.push({
            basket_id: b.id,
            symbol: a.symbol,
            script: a.script,
            currency: b.currency,
            needed: addDays(least([a.added, ...days]), -MARGIN),
          });
        }
        if (!all.length) continue;
        const first = addDays(least(all.map(e => e.day)), -MARGIN);
        for (const { symbol } of b.indexes) {
          const key = indexKey(symbol, b.currency);
          compared.set(key, {
            basket_id: 0,
            symbol: key,
            script: indexScript(symbol, b.currency),
            currency: b.currency,
            needed: least([first, compared.get(key)?.needed ?? first]),
          });
        }
      }
      return Promise.all(
        [...out, ...compared.values()].map(async s => {
          const { days = {} } = (await db.prices.get([s.basket_id, s.symbol])) ?? {};
          const past = Object.entries(days).filter(([, x]) => x.final && !x.by_hand);
          const asked = await db.fetches.get([s.basket_id, s.symbol]);
          return {
            ...s,
            asked_from: asked?.asked_from ?? null,
            last: past.map(([d]) => d).reduce((a, b) => (b > a ? b : a), '') || null,
          };
        })
      );
    }
  );
}

/**
 * Adds a script's answer. A saved price of a past day stays as it is, and so does one entered by hand.
 * `again`: this answer takes the place of all that scripts gave before.
 */
export const savePrices = (
  s: Source,
  since: Day,
  answer: { prices: Record<Day, number>; splits: Record<Day, number>; name: string },
  today: Day,
  again: boolean
) =>
  write(async () => {
    const key = { basket_id: s.basket_id, symbol: s.symbol };
    const at: [number, string] = [s.basket_id, s.symbol];
    if (s.basket_id) {
      // changed or removed while the script ran: its answer is no longer wanted
      const a = await find(s.basket_id, s.symbol);
      if (a?.script !== s.script) return;
      if (!a.name) await db.assets.update(a.id, { name: answer.name });
    }
    const saved = Object.entries((await db.prices.get(at))?.days ?? {});
    const days: Record<Day, SavedPrice> = Object.fromEntries(
      again ? saved.filter(([, x]) => x.by_hand) : saved
    );
    for (const [day, price] of Object.entries(answer.prices))
      if (!days[day] || !(days[day].final || days[day].by_hand))
        days[day] = { price, final: day < today, by_hand: false };
    await db.prices.put({ ...key, days });
    const told = await db.splits
      .where('basket_id')
      .equals(s.basket_id)
      .filter(x => x.symbol === s.symbol)
      .toArray();
    if (again) await db.splits.bulkDelete(told.map(x => x.id));
    const there = new Set(again ? [] : told.map(x => x.day));
    await db.splits.bulkAdd(
      Object.entries(answer.splits)
        .filter(([day]) => !there.has(day))
        .map(([day, ratio]) => ({ ...key, day, ratio }))
    );
    const asked_from = again || !s.asked_from ? since : least([since, s.asked_from]);
    await db.fetches.put({ ...key, asked_from, at: now(), error: '' });
  }, false);

/** The time of the last good answer stays, so that the page can say how old the prices are. */
export const saveFailure = (s: Source, error: string) =>
  write(async () => {
    const old = await db.fetches.get([s.basket_id, s.symbol]);
    const empty = { basket_id: s.basket_id, symbol: s.symbol, asked_from: null, at: null };
    await db.fetches.put({ ...(old ?? empty), error });
  }, false);

/** Prices entered by the user, which win over the script's. Null takes the day's price out. */
export const uploadPrices = (
  basketId: number,
  symbol: string,
  prices: ReadonlyMap<Day, number | null>,
  today: Day
) =>
  write(async () => {
    if ([...prices.keys()].some(d => d > today))
      throw new Refused('A price is for a day in the future');
    await known(basketId, symbol);
    const days = { ...(await db.prices.get([basketId, symbol]))?.days };
    let out = false;
    for (const [day, price] of prices)
      if (price === null) {
        delete days[day];
        out = true;
      } else days[day] = { price, final: true, by_hand: true };
    await db.prices.put({ basket_id: basketId, symbol, days });
    // the script is asked for that day again
    if (out) await db.fetches.update([basketId, symbol], { asked_from: null });
  });

/** All saved prices of a basket's assets; of the indexes, by `indexKey`, for basket 0. */
export async function prices(basketId: number): Promise<Map<string, Map<Day, number>>> {
  const rows = await db.prices.where('basket_id').equals(basketId).toArray();
  return new Map(
    rows
      .map(r => [r.symbol, new Map(Object.entries(r.days).map(([d, x]) => [d, x.price]))] as const)
      .filter(([, days]) => days.size)
  );
}

/** By asset: when its script last gave prices, and what went wrong since. */
export async function fetches(
  basketId: number
): Promise<Map<string, { at: string | null; error: string }>> {
  const rows = await db.fetches.where('basket_id').equals(basketId).toArray();
  return new Map(rows.map(r => [r.symbol, { at: r.at, error: r.error }]));
}

// --- alerts and news

/** Every one, the first one first. */
export const alerts = (basketId: number) =>
  db.alerts.where('basket_id').equals(basketId).sortBy('id');

/** What one look found, and when it was: all of it or nothing, so that a cause is never told twice or lost. */
export const saveAlerts = (
  basketId: number,
  x: {
    fresh: Pick<Alert, 'symbol' | 'cause' | 'verdict' | 'text'>[];
    back: number[];
    over: number[];
  },
  today: Day,
  at: string
) =>
  write(
    async () => {
      await db.alerts.bulkAdd(x.fresh.map(a => ({ ...a, basket_id: basketId, at, gone: null })));
      for (const id of x.back) await db.alerts.update(id, { gone: null });
      for (const id of x.over) await db.alerts.update(id, { gone: today });
      await db.watched.put({ basket_id: basketId, at });
    },
    x.fresh.length + x.back.length + x.over.length > 0
  );

export const watched = async () =>
  new Map((await db.watched.toArray()).map(x => [x.basket_id, x.at]));

/** The last look at each stock's news. `heard`: the last day with an answer. */
export async function news(
  basketId: number
): Promise<Map<string, NewsRow & { heard: Day | null }>> {
  const out = new Map<string, NewsRow & { heard: Day | null }>();
  for (const r of await db.news.where('basket_id').equals(basketId).sortBy('day'))
    out.set(r.symbol, { ...r, heard: r.error ? (out.get(r.symbol)?.heard ?? null) : r.day });
  return out;
}

/** Another look on the same day takes the place of the one before, and is counted. */
export const saveNews = (
  basketId: number,
  symbol: string,
  day: Day,
  answer: NewsRow['answer'],
  error: string
) =>
  write(async () => {
    const old = await db.news.get([basketId, symbol, day]);
    const tries = (old?.tries ?? 0) + 1;
    await db.news.put({ basket_id: basketId, symbol, day, answer, error, tries });
  });

// --- settings, scans

export const setting = async (name: string) => (await db.settings.get(name))?.value ?? null;
export const saveSetting = (name: string, value: unknown) =>
  write(() => db.settings.put({ name, value }));

/** The oldest first. */
export const scans = async (basketId: number) =>
  (await db.scans.where('basket_id').equals(basketId).sortBy('id')).map(x => x.scan);
export const lastScan = async (basketId: number) => (await scans(basketId)).at(-1) ?? null;
export const lastAnalysis = async (basketId: number) =>
  (await db.analyses.where('basket_id').equals(basketId).sortBy('id')).at(-1)?.analysis ?? null;
/** Of the scan or the analysis: its id. */
export const saveScan = (basketId: number, scan: Saved) =>
  write(() => db.scans.add({ basket_id: basketId, scan }));
export const saveAnalysis = (basketId: number, analysis: Saved) =>
  write(() => db.analyses.add({ basket_id: basketId, analysis }));
