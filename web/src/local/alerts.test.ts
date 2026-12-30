/** From a price or the news to a message on the phone, on a real database. Never the network, never Claude. */
import 'fake-indexeddb/auto';
import { beforeEach, expect, test, vi } from 'vitest';
import { follow, newCase, type Case } from '../business/case';
import { addDays, type Day } from '../business/days';
import type { Run } from './jobs';
import { MARKETS, todayIn } from './markets';
import { ntfy, runner } from './net';
import { readAll } from './news';
import * as store from './store';
import { db } from './db';
import * as watch from './watch';

vi.mock('./net', async original => ({
  ...(await original<object>()),
  ntfy: vi.fn(),
  runner: vi.fn(),
}));

const TODAY = todayIn(MARKETS.GBP);
const START = addDays(TODAY, -9);
const DAY = 86_400_000;
const phone = vi.mocked(ntfy);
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
  await watch.sendNew();
}
const messages = () => phone.mock.calls.map(x => x[2]);

/** 10 shares of A at 100, a tenth of the basket. */
beforeEach(async () => {
  vi.stubGlobal('location', { origin: 'http://127.0.0.1:8770' });
  phone.mockReset();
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
  await watch.turn(true);
});

test('each cause is told once, without amounts', async () => {
  await look();
  expect([await store.alerts(1), messages()]).toEqual([[], []]);
  for (const x of [79, 78, 90, 79]) {
    await price(x); // to and fro over the line on one day
    await look();
  }
  const [a, ...more] = await store.alerts(1);
  expect(more).toEqual([]);
  expect(a).toMatchObject({ cause: 'sell_below', verdict: 'look', gone: null });
  expect(a.sent).toBeTruthy();
  expect(phone.mock.calls.map(x => x.slice(1))).toEqual([
    ['Movers', 'Look closer: Alpha. It is under its sell price'],
  ]);
  await price(130);
  await look();
  expect((await store.alerts(1))[0].gone).toBe(TODAY);
  expect(phone).toHaveBeenCalledTimes(1);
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

test('what failed is sent at the next look, and what is over by then is not', async () => {
  await price(79);
  phone.mockRejectedValueOnce(new Error('offline'));
  await look();
  expect((await store.alerts(1))[0].sent).toBeNull();
  await look();
  await look();
  expect(phone).toHaveBeenCalledTimes(2); // the failed one, and the one that came through
  await watch.turn(false);
  await save({ sell_above: 110 });
  await price(120);
  await look();
  await price(100);
  await look();
  await watch.turn(true);
  await look();
  expect(phone).toHaveBeenCalledTimes(2);
});

test('a database that was brought to another address sends nothing', async () => {
  vi.stubGlobal('location', { origin: 'http://127.0.0.1:9999' });
  await price(79);
  await look();
  expect(await store.alerts(1)).toHaveLength(1);
  expect(phone).not.toHaveBeenCalled();
});

test('a price script that fails for a day is told', async () => {
  await store.saveFailure(await source(), 'down');
  await look();
  expect(phone).not.toHaveBeenCalled();
  await look(Date.now() + DAY + 3_600_000);
  expect((await store.alerts(1)).map(a => a.cause)).toEqual(['no_prices']);
  expect(phone).toHaveBeenCalledTimes(1);
});

// --- the news

const asked: string[] = [];
async function hear(says: object | Error, meanwhile = async () => undefined as unknown) {
  asked.length = 0;
  const said = { news: ['Warned, 29 Dec'], sources: [], summary: 'A profit warning', ...says };
  vi.mocked(runner).mockImplementation(async (path, body) => {
    if (path === '/ask') {
      asked.push((body as { prompt: string }).prompt);
      await meanwhile();
      return { job: '1' };
    }
    if (says instanceof Error) return { state: 'failed', error: says.message };
    return { state: 'done', searches: 1, answer: said };
  });
  const run = { id: 1, step: () => undefined, once: (_: string, x: () => unknown) => x() };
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
  expect(messages()).toEqual(['Look closer: Alpha. Claude is unsure: A profit warning']);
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
  expect(messages().map(x => x.includes('New rules'))).toEqual([true, false]);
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
    expect(phone).not.toHaveBeenCalled();
    await expect(hear(new Error('limit reached'))).rejects.toThrow('A could not be read. limit');
  }
  expect(await theCase()).toEqual(before);
  expect(messages()[0]).toContain('could not read its news');
  await hear({ verdict: 'nothing' });
  expect((await store.alerts(1))[0].gone).toBe(TODAY);
  expect(phone).toHaveBeenCalledTimes(1);
});
