/** Two devices and one cloud, with the real database and encryption. */
import 'fake-indexeddb/auto';
import { beforeEach, expect, test, vi } from 'vitest';
import { newCase } from '../business/case';
import { put } from './backup';
import { db, KEPT, OF_JOB } from './db';
import * as logs from './logs';
import { madeUp } from './madeUp';
import { runner } from './net';
import { refresh } from './prices';
import { answer } from './routes';
import * as store from './store';
import { away, sync } from './sync';

vi.hoisted(() => vi.stubEnv('VITE_SYNC_API_URL', 'https://sync.test'));
vi.mock('./net', async original => ({ ...(await original<object>()), runner: vi.fn() }));

const TODAY = '2026-12-29';
const PASS = 'correct horse';
const cloud = new Map<string, { version: number; payload: string; meta: unknown }>();
/** Runs once, while a push is on its way. */
let duringPush: (() => Promise<unknown>) | undefined;

const fetched = async (url: string, init?: RequestInit) => {
  const reply = (status: number, x: object) => new Response(JSON.stringify(x), { status });
  const [, , keyId = '', only] = url.replace('https://sync.test', '').split('/');
  const body = init?.body ? JSON.parse(init.body as string) : {};
  if (init?.method === 'POST') {
    const key = `key-${cloud.size + 1}`;
    cloud.set(key, { version: 1, payload: body.payload, meta: body.meta });
    return reply(201, { keyId: key, version: 1 });
  }
  const run = init?.method === 'PUT' ? duringPush : undefined;
  if (run) duringPush = undefined;
  await run?.();
  const found = cloud.get(keyId);
  if (!found) return reply(404, {});
  if (init?.method !== 'PUT')
    return reply(200, only ? { version: found.version } : { keyId, ...found });
  if (body.expectedVersion !== found.version) return reply(409, {});
  const version = found.version + 1;
  cloud.set(keyId, { version, payload: body.payload, meta: body.meta });
  return reply(200, { keyId, version });
};

/** One database runs in this process: a device is a copy of it and of `localStorage`, put back when it is used. */
const TABLES = [...KEPT, ...OF_JOB, 'notes'];
type Device = { rows: Record<string, object[]>; storage: [string, string][] };
const EMPTY: Device = { rows: {}, storage: [] };
async function leave(): Promise<Device> {
  const rows = Object.fromEntries(
    await Promise.all(TABLES.map(async t => [t, await db.table(t).toArray()] as const))
  );
  return { rows, storage: Object.entries({ ...localStorage }) };
}
async function become(x: Device): Promise<void> {
  for (const t of TABLES) {
    await db.table(t).clear();
    await db.table(t).bulkAdd(x.rows[t] ?? []);
  }
  localStorage.clear();
  for (const [k, v] of x.storage) localStorage.setItem(k, v);
}

const basket = (name = 'One', bio = 'x') =>
  store.createBasket({ name, currency: 'GBP', bio, markets: [], indexes: null }, TODAY);
const money = (amount: number, id = 1) =>
  store.record(
    id,
    { day: TODAY, kind: 'money_in', amount, symbol: '', quantity: 0, note: '' },
    TODAY
  );
const amounts = async (id = 1) => (await store.events(id)).map(e => e.amount);
const follow = (symbol: string, id = 1) =>
  store.addAsset(id, { symbol, name: symbol, kind: 'Stock', script: 'x' }, TODAY);
const say = (symbol: string, summary: string, id = 1) =>
  store.saveCases(id, new Map([[symbol, { ...newCase(TODAY), summary }]]));
const said = async (id = 1) =>
  (await db.cases.where('basket_id').equals(id).sortBy('id')).map(c => c.content.summary);
const scan = (at: string, id = 1) => store.saveScan(id, { at });
const scans = async () => (await db.scans.toArray()).map(s => s.scan.at);

/** The Mac has the runner's code and what `fill` makes; the phone is connected to it. */
async function macAndPhone(fill: () => Promise<unknown> = () => Promise.resolve()) {
  await basket();
  await follow('VOD');
  await fill();
  localStorage.setItem('runner-code', 'code');
  await answer('POST', '/sync/setup', { passphrase: PASS });
  const mac = await leave();
  await become(EMPTY);
  const { keyId } = Object.fromEntries(
    mac.storage.map(([k, v]) => [k.replace('stock-baskets.sync.', ''), v])
  );
  await answer('POST', '/sync/link', { key: keyId, passphrase: PASS });
  return { mac, phone: await leave(), keyId };
}

beforeEach(async () => {
  vi.stubGlobal('fetch', fetched);
  vi.stubGlobal('navigator', { locks: { request: (_: string, work: () => unknown) => work() } });
  vi.mocked(runner).mockReset();
  vi.mocked(runner).mockImplementation((async (path: string, body?: object) =>
    path.startsWith('/store') ? {} : madeUp({})(path, body)) as typeof runner);
  cloud.clear();
  duringPush = undefined;
  localStorage.clear();
  await db.delete();
  await db.open();
});

test('a trade on the phone reaches the Mac, which keeps its history', async () => {
  const { mac, phone } = await macAndPhone(async () => {
    await say('VOD', 'old');
    await say('VOD', 'new');
    await store.saveNews(1, 'VOD', '2026-12-27', { a: 1 }, '');
    await store.saveNews(1, 'VOD', '2026-12-28', { a: 2 }, '');
    await store.saveNews(1, 'VOD', TODAY, null, 'limit');
    await scan('first');
    await scan('second');
    await store.saveSetting('command', 'claude-mine');
  });
  await become(phone);
  expect(away()).toBe(true);
  expect([await said(), await scans(), await store.setting('command')]).toEqual([
    ['new'],
    [],
    null,
  ]);
  expect((await store.news(1)).get('VOD')).toMatchObject({ error: 'limit', heard: '2026-12-28' });
  expect(await db.news.count()).toBe(2);
  await money(500);
  await say('VOD', 'of the phone');
  await sync.catchUp();

  await become(mac);
  await sync.catchUp();
  expect(away()).toBe(false);
  expect(await amounts()).toEqual([500]);
  expect(await said()).toEqual(['old', 'new', 'of the phone']);
  expect((await store.cases(1)).get('VOD')?.summary).toBe('of the phone');
  expect(await db.news.count()).toBe(3);
  expect(await scans()).toEqual(['first', 'second']);
  expect(await store.setting('command')).toBe('claude-mine');
  expect(sync.status().pendingChangeSince).toBeUndefined();
});

test('a stock or basket that is gone takes its history with it, and no other', async () => {
  const { mac, phone } = await macAndPhone(async () => {
    await basket('Two');
    for (const id of [1, 2]) {
      if (id === 2) await follow('VOD', id);
      await say('VOD', `old ${id}`, id);
      await say('VOD', `new ${id}`, id);
      await scan(`${id}`, id);
    }
  });
  await become(phone);
  await store.deleteAsset(1, 'VOD');
  await sync.push();
  await become(mac);
  await sync.pull();
  expect([await said(1), await said(2)]).toEqual([[], ['old 2', 'new 2']]);
  const now = await leave();
  await become(phone);
  await sync.pull();
  await store.deleteBasket(2);
  await sync.push();
  await become(now);
  await db.answers.add({ basket_id: 2, key: 'x', value: 1 });
  await sync.pull();
  expect([await said(2), await scans(), await db.answers.count()]).toEqual([[], ['1'], 0]);
});

test('two baskets that got the same number are not mixed up', async () => {
  const { mac, phone } = await macAndPhone();
  await become(phone);
  await basket('Of the phone', 'its bio');
  await sync.push();
  await become(mac);
  const id = await basket('Of the Mac', 'another bio');
  await scan('of the Mac', id);
  await say('VOD', 'of the Mac', id);
  await sync.catchUp();
  expect(await answer('GET', '/sync')).toMatchObject({ conflict: {}, unsent: true });
  await answer('POST', '/sync/resolve', { keep: 'take-remote' });
  expect((await store.baskets()).map(b => b.name)).toEqual(['One', 'Of the phone']);
  expect([await scans(), await said(id)]).toEqual([[], []]);
  // written to the disk before
  expect(JSON.stringify(vi.mocked(runner).mock.calls)).toContain('Of the Mac');
});

test("the Mac's data stays when it can't be written to the disk first", async () => {
  const { mac, phone } = await macAndPhone();
  await become(phone);
  await money(1);
  await sync.push();
  await become(mac);
  await money(2);
  await sync.catchUp();
  vi.mocked(runner).mockRejectedValue(new Error('no disk'));
  await expect(answer('POST', '/sync/resolve', { keep: 'take-remote' })).rejects.toThrow('no disk');
  expect(await amounts()).toEqual([2]);
  expect(sync.status().conflict).toBeDefined();
  await answer('POST', '/sync/resolve', { keep: 'take-remote', anyway: true });
  expect(await amounts()).toEqual([1]);
  expect(sync.status().conflict).toBeUndefined();
});

test('a change during a push or just before an import is not lost', async () => {
  const { mac, phone } = await macAndPhone();
  await become(phone);
  await money(1);
  duringPush = () => money(2);
  await sync.push();
  expect(sync.status().pendingChangeSince).toBeDefined();
  await sync.catchUp();
  expect(sync.status().pendingChangeSince).toBeUndefined();

  await become(mac);
  const deciding = sync.pull();
  await money(3);
  await deciding.catch(() => undefined);
  expect(await amounts()).toContain(3);
  expect(sync.status().pendingChangeSince).toBeDefined();
});

test('a job on the Mac lives through a trade on the phone', async () => {
  const { mac, phone } = await macAndPhone();
  await become(phone);
  await money(7);
  await sync.push();
  await become(mac);
  const job = { what: 'check', symbol: 'VOD', began: 1, step: '', error: '' } as const;
  await db.jobs.add({ ...job, basket_id: 1, running: true, saved: false });
  await sync.catchUp();
  expect([await amounts(), (await db.jobs.get(1))?.running]).toEqual([[7], true]);
});

test('a restored backup goes to the other devices, new prices and failures are no change', async () => {
  const { mac } = await macAndPhone();
  await become(mac);
  const [source] = await store.sources();
  await store.saveFailure(source, 'down');
  expect(sync.status().pendingChangeSince).toBeUndefined();
  await put({ app: 'stock-baskets', version: 1, tables: mac.rows });
  expect(sync.status().pendingChangeSince).toBeDefined();
});

test('the phone asks for no prices, so that it sends no failures', async () => {
  const { phone } = await macAndPhone();
  await become(phone);
  await refresh();
  expect((await db.fetches.toArray()).filter(f => f.error)).toEqual([]);
});

test('what is not a copy of this app is refused, and Wealth Atlas refuses ours', async () => {
  const { keyId } = await macAndPhone();
  const { createSync, decryptJson, encryptJson } = await import('wealth-sync');
  const ours = cloud.get(keyId)!;
  const copy = await decryptJson<{ schemaVersion: number }>(ours.payload, ours.meta as never, PASS);
  expect(copy.schemaVersion).toBeGreaterThan(1000);
  const replace = vi.fn();
  const atlas = createSync({
    prefix: 'sync.',
    apiUrl: 'https://sync.test',
    appName: 'Wealth Atlas',
    schemaVersion: 31,
    read: async () => ({}),
    replace,
  });
  await expect(atlas.link(keyId, PASS)).rejects.toThrow(/newer version of Wealth Atlas/);
  expect(replace).not.toHaveBeenCalled();
  expect(sync.status().keyId).toBe(keyId); // each has its own names

  const theirs = await encryptJson({ schemaVersion: 31, data: { assets: [] } }, PASS, 31);
  cloud.set('atlas', { version: 1, ...theirs });
  const link = answer('POST', '/sync/link', { key: 'atlas', passphrase: PASS });
  await expect(link).rejects.toThrow('not of Stock Baskets');
  expect((await store.baskets()).length).toBe(1);
});

test('an empty device is no start, and secrets stay out of the logs', async () => {
  const setup = answer('POST', '/sync/setup', { passphrase: PASS });
  await expect(setup).rejects.toThrow('no baskets');
  await basket();
  await answer('POST', '/sync/setup', { passphrase: PASS });
  await expect(answer('POST', '/sync/link', { key: 'key-1', passphrase: 'no' })).rejects.toThrow(
    'passphrase is not the right one'
  );
  const logged = logs.show({ source: '', problems: false, q: '' }).rows.map(r => logs.row(r.id));
  expect(logged.length).toBeGreaterThan(0);
  expect(JSON.stringify(logged)).not.toContain(PASS);
});
