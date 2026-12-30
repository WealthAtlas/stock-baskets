import 'fake-indexeddb/auto';
import { beforeEach, expect, test } from 'vitest';
import { newCase } from '../business/case';
import { addDays, type Day } from '../business/days';
import { put } from './backup';
import { db, KEPT, type EventRow } from './db';
import * as store from './store';

const TODAY = '2026-12-29';
const ASSET = { symbol: 'VOD', name: 'Vodafone', kind: 'Stock', script: 'good' };
let id: number;

const buy = (quantity: number, amount: number, addCapital = false, day: Day = TODAY) =>
  store.recordBuy(id, { day, symbol: 'VOD', quantity, amount, note: '' }, TODAY, addCapital, ASSET);
const money = (kind: 'money_in' | 'money_out', amount: number, day: Day = TODAY) =>
  store.record(id, { day, kind, amount, symbol: '', quantity: 0, note: '' }, TODAY);
const saved = async () =>
  (await store.events(id)).map(e => [e.kind, e.amount] as [EventRow['kind'], number]);
const source = async () => (await store.sources()).find(s => s.symbol === 'VOD')!;
const answer = (prices: Record<Day, number>, splits: Record<Day, number> = {}) => ({
  prices,
  splits,
  name: '',
});

beforeEach(async () => {
  await db.delete();
  await db.open();
  const x = { name: 'One', currency: 'GBP', bio: 'x', markets: [], indexes: null };
  id = await store.createBasket(x, TODAY);
});

test('a buy beyond the cash saves nothing until the user agrees', async () => {
  await expect(buy(10, 1000)).rejects.toMatchObject({ missing: 1000 });
  expect(await saved()).toEqual([]);
  expect((await store.assets(id)).size).toBe(0);
  await money('money_in', 400);
  await buy(10, 1000, true);
  expect(await saved()).toEqual([
    ['money_in', 400],
    ['buy', 1000],
    ['money_in', 600],
  ]);
});

test('capital that came with a buy follows it', async () => {
  const event = await buy(10, 1000, true);
  const edit = (amount: number, add = false) =>
    store.editEvent(id, event, { day: TODAY, quantity: 10, amount, note: '' }, TODAY, add);
  await edit(700);
  expect(await saved()).toContainEqual(['money_in', 700]);
  await expect(edit(900)).rejects.toMatchObject({ missing: 200 });
  expect(await saved()).toContainEqual(['money_in', 700]);
  await edit(900, true);
  expect(await saved()).toContainEqual(['money_in', 900]);
  await store.deleteEvent(id, event, TODAY);
  expect(await saved()).toEqual([]);
});

test('what would make a later event impossible is refused, and nothing changes', async () => {
  const first = await money('money_in', 500, '2026-12-01');
  await money('money_out', 500);
  await expect(store.deleteEvent(id, first, TODAY)).rejects.toThrow('only 0.00 cash');
  expect(await saved()).toHaveLength(2);
});

test('an event of another basket is out of reach', async () => {
  const event = await money('money_in', 500);
  await expect(store.deleteEvent(id + 1, event, TODAY)).rejects.toThrow('no such entry');
});

test('the price of a past day never changes, except by hand', async () => {
  await store.addAsset(id, ASSET, TODAY);
  const yesterday = addDays(TODAY, -1);
  const give = async (a: number, b: number, again = false) =>
    store.savePrices(
      await source(),
      yesterday,
      answer({ [yesterday]: a, [TODAY]: b }),
      TODAY,
      again
    );
  const prices = async () => Object.fromEntries((await store.prices(id)).get('VOD')!);
  await give(100, 101);
  await give(200, 102);
  expect(await prices()).toEqual({ [yesterday]: 100, [TODAY]: 102 });
  await store.uploadPrices(id, 'VOD', new Map([[yesterday, 99]]), TODAY);
  await give(300, 103, true); // "Fetch all again" keeps what was uploaded
  expect(await prices()).toEqual({ [yesterday]: 99, [TODAY]: 103 });
  await store.uploadPrices(id, 'VOD', new Map([[yesterday, null]]), TODAY);
  expect((await source()).asked_from).toBeNull();
});

test('the answer of a script that was changed meanwhile is dropped', async () => {
  await store.addAsset(id, ASSET, TODAY);
  const old = await source();
  await store.changeAsset(id, 'VOD', { name: '', script: 'better' });
  await store.savePrices(old, TODAY, answer({ [TODAY]: 5 }), TODAY, false);
  expect((await store.prices(id)).size).toBe(0);
});

test('a split of the script counts once, and not beside one recorded by hand', async () => {
  await buy(10, 1000, true, '2026-12-01');
  const give = async () =>
    store.savePrices(
      await source(),
      TODAY,
      answer({ [TODAY]: 5 }, { '2026-12-10': 2 }),
      TODAY,
      false
    );
  await give();
  await give();
  const splits = async () => (await store.events(id)).filter(e => e.kind === 'split');
  expect((await splits()).map(e => [e.day, e.quantity])).toEqual([['2026-12-10', 2]]);
  await db.splits.clear();
  const byHand = {
    day: '2026-12-12',
    kind: 'split',
    amount: 0,
    symbol: 'VOD',
    quantity: 2,
  } as const;
  await store.record(id, { ...byHand, note: '' }, TODAY);
  await give();
  expect((await splits()).map(e => e.day)).toEqual(['2026-12-12']);
});

test('a case made on the day of a split has its prices already', async () => {
  await store.addAsset(id, ASSET, TODAY);
  const split = { [TODAY]: 2 };
  await store.savePrices(await source(), TODAY, answer({ [TODAY]: 5 }, split), TODAY, false);
  const at = (day: Day) => newCase(day, { sell_below: 100 });
  const sellBelow = async () => (await store.cases(id)).get('VOD')!.sell_below;
  await store.saveCases(id, new Map([['VOD', at(TODAY)]]));
  expect(await sellBelow()).toBe(100);
  await store.saveCases(id, new Map([['VOD', at(addDays(TODAY, -1))]]));
  expect(await sellBelow()).toBe(50);
});

test('a deleted basket takes its own things only', async () => {
  await buy(10, 1000, true);
  const x = { name: 'Two', currency: 'GBP', bio: 'y', markets: [], indexes: null };
  const other = await store.createBasket(x, TODAY);
  await store.deleteBasket(id);
  expect((await store.baskets()).map(b => [b.id, b.bio])).toEqual([[other, 'y']]);
  expect(await db.events.count()).toBe(0);
});

test('a backup brings everything back, and one that can not be read changes nothing', async () => {
  await buy(10, 1000, true);
  await store.saveSetting('x', 1);
  const read = async () =>
    Object.fromEntries(await Promise.all(KEPT.map(async t => [t, await db.table(t).toArray()])));
  const tables = await read();
  await store.deleteBasket(id);
  await put({ app: 'stock-baskets', version: 1, tables });
  expect(await read()).toEqual(tables);
  const twice = { ...tables, events: [...tables.events, tables.events[0]] };
  await expect(put({ app: 'stock-baskets', version: 1, tables: twice })).rejects.toThrow();
  expect(await read()).toEqual(tables);
});
