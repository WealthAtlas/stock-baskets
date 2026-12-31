/** Restoring replaces everything, with the real database and a disk like the runner's. */
import 'fake-indexeddb/auto';
import { beforeEach, expect, test, vi } from 'vitest';
import { make, save, state } from './backup';
import { db } from './db';
import { NoAnswer, runner } from './net';
import { answer } from './routes';
import * as store from './store';

vi.mock('./net', async original => ({ ...(await original<object>()), runner: vi.fn() }));

const TODAY = '2026-12-29';
const disk = new Map<string, { at: string; value: object }[]>();
/** Runs once, before the disk answers. */
let meanwhile: (() => Promise<unknown>) | undefined;
let clock = 0;

const basket = (name: string) =>
  store.createBasket({ name, currency: 'GBP', bio: 'x', markets: [], indexes: null }, TODAY);
const names = async () => (await store.baskets()).map(b => b.name);
const lastAt = async () => (await answer<{ at: string }>('GET', '/backup')).at;
const kept = (place: string) => JSON.stringify(disk.get(`/store/stock-baskets-dev${place}`) ?? []);

beforeEach(async () => {
  disk.clear();
  meanwhile = undefined;
  localStorage.clear();
  localStorage.setItem('runner-code', 'code');
  vi.mocked(runner).mockImplementation((async (path: string, body?: object) => {
    const first = meanwhile;
    meanwhile = undefined;
    await first?.();
    const files = disk.get(path) ?? [];
    if (!body && !files.length) throw new NoAnswer('nothing', 404);
    if (!body) return files.at(-1);
    const at = new Date(Date.UTC(2026, 11, 29, 9, 0, ++clock)).toISOString();
    disk.set(path, [...files, { at, value: JSON.parse(JSON.stringify(body)) }]);
    return { at };
  }) as typeof runner);
  await db.delete();
  await db.open();
});

test('a restore keeps what it replaced apart, so that the last backup stays the last', async () => {
  await basket('Good');
  await save();
  await basket('Mistake');
  const at = await lastAt();
  await answer('POST', '/backup/restore', { at });
  expect(await names()).toEqual(['Good']);
  expect(await lastAt()).toBe(at);
  expect((await state()).backed_up).toBe(at);
  expect(kept('')).not.toContain('Mistake');
  expect(kept('/replaced')).toContain('Mistake');
});

test('only the backup that the user agreed to is restored, and never over a change they just made', async () => {
  await basket('Old');
  await save();
  const at = await lastAt();
  await basket('New');
  await save();
  await expect(answer('POST', '/backup/restore', { at })).rejects.toThrow('newer backup');

  const newest = await lastAt();
  meanwhile = () => basket('Meanwhile');
  await expect(answer('POST', '/backup/restore', { at: newest })).rejects.toThrow('meanwhile');
  expect(await names()).toEqual(['Old', 'New', 'Meanwhile']);
});

test('a file comes back whole, but not its command for Claude', async () => {
  await basket('In the file');
  await store.saveSetting('command', 'of the file');
  const file = JSON.parse(JSON.stringify(await make()));
  await db.baskets.clear();
  await basket('Here');
  await store.saveSetting('command', 'mine');
  await answer('POST', '/backup/file', { file });
  expect(await names()).toEqual(['In the file']);
  expect(await store.setting('command')).toBe('mine');
  expect(kept('/replaced')).toContain('Here');
  expect((await state()).backed_up).toBeNull(); // so it is written to the disk at the next look
});

test('what is no backup changes nothing, and without a disk the user decides', async () => {
  await basket('In the file');
  const file = JSON.parse(JSON.stringify(await make()));
  await basket('Here');
  for (const wrong of [null, {}, { ...file, app: 'wealth-atlas' }, { ...file, version: 99 }])
    await expect(answer('POST', '/backup/file', { file: wrong })).rejects.toThrow('This file');
  vi.mocked(runner).mockRejectedValue(new Error('no disk'));
  await expect(answer('POST', '/backup/file', { file })).rejects.toMatchObject({ unsaved: true });
  expect(await names()).toEqual(['In the file', 'Here']);
  await answer('POST', '/backup/file', { file, anyway: true });
  expect(await names()).toEqual(['In the file']);
});
