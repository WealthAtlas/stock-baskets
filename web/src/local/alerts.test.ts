/** From a price or the news to an alert, on a real database. Never the network, never Claude. */
import 'fake-indexeddb/auto';
import { beforeEach, expect, test, vi } from 'vitest';
import { follow, newCase, type Case } from '../business/case';
import { addDays, type Day } from '../business/days';
import { now } from '../business/today';
import type { Run } from './jobs';
import { MARKETS, todayIn } from './markets';
import { madeUp } from './madeUp';
import { runner } from './net';
import { readAll } from './news';
import { readPlan } from './plans';
import * as store from './store';
import { db } from './db';
import * as watch from './watch';

vi.mock('./net', async original => ({
  ...(await original<object>()),
  runner: vi.fn(),
}));

const TODAY = todayIn(MARKETS.GBP);
const START = addDays(TODAY, -9);
const DAY = 86_400_000;
const caseWith = (more: Partial<Case> = {}) =>
  newCase(START, { verdict: 'stands', summary: 'Fine', share: 10, sell_below: 80, ...more });
const save = (more?: Partial<Case>, symbol = 'A') =>
  store.saveCases(1, new Map([[symbol, caseWith(more)]]));
const source = async (symbol = 'A') => (await store.sources()).find(s => s.symbol === symbol)!;
const price = async (x: number, splits: Record<Day, number> = {}) =>
  store.savePrices(
    await source(),
    START,
    { prices: { [TODAY]: x }, splits, name: '' },
    TODAY,
    false
  );
/** Looks also when the markets are closed. */
async function look(now = Date.now()) {
  await watch.look((await store.basket(1))!, now);
}
const told = async () => (await store.alerts(1)).map(a => a.text);

/** 10 shares of A at 100, a tenth of the basket. */
beforeEach(async () => {
  await db.delete();
  await db.open();
  const about = { name: 'Movers', currency: 'GBP', bio: '', markets: [], indexes: [] };
  await store.createBasket(about, START);
  const cash = { day: START, kind: 'money_in' as const, amount: 10_000, symbol: '', quantity: 0 };
  await store.record(1, { ...cash, note: '' }, TODAY);
  const buy = { day: START, symbol: 'A', quantity: 10, amount: 1000, note: 'Secret note' };
  const asset = { symbol: 'A', name: 'Alpha', kind: 'Stock', script: 'x' };
  await store.recordBuy(1, buy, TODAY, false, asset);
  await save();
  await price(100);
});

test('each cause is told once', async () => {
  await look();
  expect(await told()).toEqual([]);
  for (const x of [79, 78, 90, 79]) {
    await price(x); // to and fro over the line on one day
    await look();
  }
  const [a, ...more] = await store.alerts(1);
  expect(more).toEqual([]);
  expect(a).toMatchObject({ cause: 'sell_below', verdict: 'look', gone: null });
  expect(a.text).toBe('It is under its sell price');
  await price(130);
  await look();
  expect((await store.alerts(1)).map(x => x.gone)).toEqual([TODAY]);
});

test('a line says since when its newest reason is there', async () => {
  const line = async () =>
    now(await readPlan((await store.basket(1))!), TODAY, [
      { symbol: 'A', cause: 'sell_below', day: START },
      { symbol: 'A', cause: 'unclear', day: addDays(START, 3) },
      { symbol: 'B', cause: 'sell_below', day: TODAY },
    ]).lines[0];
  expect((await line()).since).toBe(null); // nothing to do
  await price(79);
  expect((await line()).since).toBe(START);
  await save({ verdict: 'unclear' });
  expect((await line()).since).toBe(addDays(START, 3));
});

test('a sell price is shown on the Mac once, and only when that is allowed', async () => {
  const shown = vi.fn();
  const made = (permission: string) =>
    vi.stubGlobal(
      'Notification',
      Object.assign(
        function (title: string, x: { body: string }) {
          shown(title, x.body);
        },
        { permission }
      )
    );
  await price(79);
  made('granted');
  await look();
  await look();
  expect(shown.mock.calls).toEqual([['Movers', 'A: It is under its sell price']]);
  await db.alerts.clear();
  made('default');
  await look();
  expect(await told()).toHaveLength(1);
  expect(shown).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
});

test('no price sets off nothing and ends nothing, and a split is no crash', async () => {
  await price(50, { [TODAY]: 2 });
  await look();
  expect(await store.alerts(1)).toEqual([]);
  await price(39); // its sell price is 40 now
  await look();
  expect((await store.alerts(1)).map(a => [a.symbol, a.gone])).toEqual([['A', null]]);
  await db.prices.clear();
  await look();
  expect((await store.alerts(1)).map(a => a.gone)).toEqual([null]);
});

test('a price script that fails for a day is told', async () => {
  await store.saveFailure(await source(), 'down');
  await look();
  expect(await told()).toEqual([]);
  await look(Date.now() + DAY + 3_600_000);
  expect((await store.alerts(1)).map(a => a.cause)).toEqual(['no_prices']);
});

// --- the news

const asked: string[] = [];
async function hear(says: object | Error, meanwhile = async () => undefined as unknown) {
  asked.length = 0;
  const said = { news: ['Warned, 29 Dec'], sources: [], summary: 'A profit warning', ...says };
  const claude = async (_: string, prompt: string) => {
    asked.push(prompt);
    await meanwhile();
    return says instanceof Error ? says : said;
  };
  vi.mocked(runner).mockImplementation(madeUp({ claude }) as typeof runner);
  const nothing = () => undefined;
  const run = { id: 1, step: nothing, tell: nothing, once: (_: string, x: () => unknown) => x() };
  await readAll({ ...run, forget: () => undefined } as unknown as Run);
}
const theCase = async () => (await store.cases(1)).get('A')!;

test('news changes the verdict and never the prices, and says sell only with a source', async () => {
  const before = await theCase();
  await hear({ verdict: 'nothing' });
  expect(await theCase()).toEqual(before);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatch(/^A \(Alpha\)/);
  expect(asked[0]).not.toMatch(/1000|9000|10000/);
  await hear({ verdict: 'unclear' });
  const { sell_below, share, review } = before;
  expect(await theCase()).toMatchObject({
    verdict: 'unclear',
    heard: TODAY,
    sell_below,
    share,
    review,
  });
  await look();
  expect(await told()).toEqual(['Claude is unsure: A profit warning']);
  await hear({ verdict: 'broken' });
  await look();
  expect((await store.alerts(1)).at(-1)!.verdict).toBe('look');
  await hear({ verdict: 'broken', sources: ['https://a.example/x'] });
  await look();
  expect((await store.alerts(1)).at(-1)!.verdict).toBe('sell');
});

test('a new doubt is told beside an old one', async () => {
  await save({ verdict: 'unclear', summary: 'New rules' });
  await look();
  await hear({ verdict: 'unclear' });
  await look();
  expect((await told()).map(x => x.includes('New rules'))).toEqual([true, false]);
  // the full check that the user then asks for doesn't tell the same doubt again
  const heard = await theCase();
  expect(follow(newCase(TODAY, { verdict: 'unclear' }), heard).heard).toBe(TODAY);
  expect(follow(newCase(TODAY, { verdict: 'stands' }), heard).heard).toBeNull();
});

test('news keeps the prices right after a split, and a case that changed meanwhile', async () => {
  await price(50, { [TODAY]: 2 });
  await hear({ verdict: 'unclear' });
  expect((await theCase()).sell_below).toBe(40);
  const mine = { summary: 'Checked by the user' };
  await hear({ verdict: 'broken' }, () => save(mine));
  expect(await theCase()).toMatchObject(mine);
});

test('news that can not be read is told after all tries, until it works', async () => {
  const before = await theCase();
  for (let i = 0; i < 3; i++) {
    expect(await told()).toEqual([]);
    await expect(hear(new Error('limit reached'))).rejects.toThrow('A could not be read. limit');
  }
  expect(await theCase()).toEqual(before);
  expect((await told())[0]).toContain('could not read its news');
  await hear({ verdict: 'nothing' });
  expect((await store.alerts(1)).map(x => x.gone)).toEqual([TODAY]);
});

test('an overdue look is told of its own basket only', async () => {
  const about = { name: 'Other', currency: 'GBP', bio: '', markets: [], indexes: [] };
  const other = await store.createBasket(about, START);
  const now = Date.parse('2026-03-11T12:00:00Z'); // a Wednesday, London is open
  const none = { fresh: [], back: [], over: [] };
  const lookedAt = (id: number, at: number) =>
    store.saveAlerts(id, none, '2026-03-11', new Date(at).toISOString());
  await lookedAt(1, now - 2 * DAY);
  await lookedAt(other, now - 60_000);
  expect(await watch.late(now)).toEqual(new Set([1]));
});
