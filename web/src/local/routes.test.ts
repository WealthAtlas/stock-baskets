/** What the pages ask, from money to the figures they show. */
import 'fake-indexeddb/auto';
import { beforeEach, expect, test, vi } from 'vitest';
import { addDays } from '../business/days';
import { db } from './db';
import { MARKETS, todayIn } from './markets';
import { NoAnswer, runner } from './net';
import { answer } from './routes';
import { match, search } from './stocks';

vi.mock('./net', async original => ({ ...(await original<object>()), runner: vi.fn() }));

const TODAY = todayIn(MARKETS.INR);
const YESTERDAY = addDays(TODAY, -1);
interface Shown {
  [key: string]: unknown;
  assets: Record<string, unknown>[];
  others: Record<string, unknown>[];
  contributions: Record<string, unknown>[];
  changelog: Record<string, unknown>[];
  indexes: Record<string, unknown>[];
}
const show = () => answer<Shown>('GET', '/baskets/1');
const add = (script = 'good') =>
  answer('POST', '/baskets/1/assets', { symbol: 'ABC', name: 'A Ltd', script });
const trade = (more: object = {}) =>
  answer('POST', '/baskets/1/trades', {
    kind: 'buy',
    day: YESTERDAY,
    symbol: 'ABC',
    quantity: 10,
    price: 99,
    fees: 10,
    ...more,
  });

beforeEach(async () => {
  vi.stubGlobal('navigator', { locks: { request: (_: string, work: () => unknown) => work() } });
  vi.stubGlobal('location', { origin: 'http://127.0.0.1:8770' });
  vi.mocked(runner).mockImplementation(async (path, body) => {
    const { script } = body as { script: string };
    if (path !== '/script') throw new NoAnswer('no network');
    if (script === 'bad') return { error: 'source is down' };
    return { ok: { prices: { [YESTERDAY]: 100, [TODAY]: 110 }, currency: 'INR' } };
  });
  await db.delete();
  await db.open();
  await answer('POST', '/baskets', { name: 'One', currency: 'INR', bio: 'x' });
});

test('from capital to the growth beside the index', async () => {
  await add();
  await expect(trade()).rejects.toMatchObject({ missing: 1000 });
  await answer('POST', '/baskets/1/money', { kind: 'money_in', day: YESTERDAY, amount: 2000 });
  await trade();
  const b = await show();
  expect(b.assets).toMatchObject([{ symbol: 'ABC', cost: 1000, value: 1100, price: 110 }]);
  expect(b).toMatchObject({ capital: 2000, cash: 1000, value: 2100 });
  expect(b.growth).toBeCloseTo(5);
  expect(b.unit_price).toBeCloseTo(105);
  expect(b.indexes[0].growth).toBeCloseTo(10);
  expect(b.contributions).toMatchObject([{ symbol: 'ABC', gain: 100, held: true }]);
});

test('fees make a buy dearer and a sale smaller', async () => {
  await add();
  await trade({ add_capital: true });
  expect(await show()).toMatchObject({ capital: 1000, cash: 0 });
  await trade({ kind: 'sell', day: TODAY, price: 110 });
  const b = await show();
  expect([b.cash, b.assets, b.others[0].sold]).toEqual([1090, [], true]);
  expect(b.contributions).toMatchObject([{ gain: 90, held: false }]);
});

test('a stock without prices is unknown until they are uploaded', async () => {
  expect(await add('bad')).toMatchObject({ prices_error: 'source is down' });
  await trade({ add_capital: true });
  expect(await show()).toMatchObject({ value: null, growth: null, unit_price: null });
  const text = `${YESTERDAY}, 100\n${TODAY}, 120`;
  await answer('POST', '/baskets/1/assets/ABC/prices', { text });
  expect(await show()).toMatchObject({ value: 1200 });
});

test('a split by hand', async () => {
  await add();
  await trade({ add_capital: true });
  const split = { kind: 'split', day: TODAY, symbol: 'ABC', ratio: 2 };
  await answer('POST', '/baskets/1/money', split);
  const b = await show();
  expect(b.assets).toMatchObject([{ quantity: 20, value: 2200 }]);
  expect(b.changelog[0]).toMatchObject({ kind: 'split', by_script: false });
});

test('a wrong trade is refused and saves nothing', async () => {
  await add();
  const wrong = [
    { kind: 'gift' },
    { quantity: 0 },
    { price: null },
    { total: 5 },
    { fees: -1 },
    { day: addDays(TODAY, 1) },
    { kind: 'sell' },
  ];
  for (const x of wrong)
    await expect(trade({ add_capital: true, ...x }), JSON.stringify(x)).rejects.toThrow();
  expect((await show()).changelog.filter(e => e.type !== 'bio')).toEqual([]);
});

test('a stock is found by its symbol first, then by the largest, in every market of the basket', async () => {
  const rows = [
    { symbol: 'HDFCBANK', name: 'HDFC Bank Limited' },
    { symbol: 'TATASTEEL', name: 'Tata Steel Limited' },
    { symbol: 'TMPV', name: 'Tata Motors Passenger Vehicles Limited' },
    { symbol: 'TATA', name: 'Something Else' },
  ];
  const by = (typed: string) => match(rows, typed, 9).map(x => x.symbol);
  expect(by('tata')).toEqual(['TATA', 'TATASTEEL', 'TMPV']);
  expect([by('motors tata'), by('bank'), by(' ')]).toEqual([['TMPV'], ['HDFCBANK'], []]);

  const at = Date.now();
  const vod = { symbol: 'VOD', name: 'Vodafone Group' };
  await db.lists.bulkPut([
    { code: 'GBP', at, rows: [vod] },
    { code: 'USD', at: 0, rows: [vod, { symbol: 'ASML', name: 'ASML Holding' }] }, // old, and Yahoo is down
    { code: 'EUR', at, rows: [{ symbol: 'ASME', name: 'ASML Holding' }] },
  ]);
  const found = async (typed: string, ...codes: string[]) =>
    (await search(MARKETS.GBP, typed, codes)).map(x => x.symbol);
  expect(await found('vod', 'GBP', 'USD', 'EUR')).toEqual(['VOD', 'VOD.US']);
  expect(await found('asml', 'GBP', 'USD', 'EUR')).toEqual(['ASML.US', 'ASME.DE']);
  expect(await found('asme.de', 'GBP', 'USD')).toEqual([]);
  expect(await found('vod', 'GBP', 'INR')).toEqual(['VOD']); // one that is out of reach
});
