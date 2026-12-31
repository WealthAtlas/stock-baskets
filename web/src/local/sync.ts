/**
 * The same baskets on every device of the user, through wealth-sync: the whole database as one encrypted copy in the cloud. Each
 * sync replaces everything on one side, so its rules (`wealth-sync/CLAUDE.md`) come first. Here is what of this app is in the copy,
 * and how it is put in place. Why, table by table: docs/sync.md.
 */
import { createSync } from 'wealth-sync';
import { Refused } from '../business/changes';
import { REPLACED } from '../replaced';
import { db, KEPT, OF_JOB } from './db';
import { note } from './logs';
import { codeState } from './net';

const APP = 'stock-baskets';
/**
 * Of the copy: one more when a synced table changes its rows. It began above 1000 because Wealth Atlas uses the same cloud: it refuses
 * a copy with a higher number than its own (31 in 2026), and would else empty itself with a key of this app.
 */
const VERSION = 1001;
/** The work goes on without an answer after it: sync must not hold up alerts. */
const PATIENCE = 20_000;

interface Row {
  id?: number;
  basket_id: number;
  symbol?: string;
  day?: string;
  error?: string;
}
interface Copy {
  app: string;
  tables: Record<string, object[]>;
}

/** Only the newest row of each `of` is read by the app and synced. The older ones stay on the device that has them. */
const NEWEST = {
  cases: { of: (r: Row) => `${r.basket_id} ${r.symbol}`, age: (r: Row) => r.id! },
  analyses: { of: (r: Row) => `${r.basket_id}`, age: (r: Row) => r.id! },
  news: { of: (r: Row) => `${r.basket_id} ${r.symbol}`, age: (r: Row) => r.day! },
} as const;
type History = keyof typeof NEWEST;
const HISTORY = Object.keys(NEWEST) as History[];
/** Scans are too large. In the settings is the command that starts Claude on this Mac. */
const NOT = ['scans', 'settings', ...HISTORY] as string[];
const WHOLE = KEPT.filter(t => !NOT.includes(t));
const SYNCED = [...WHOLE, ...HISTORY];

function newest(table: History, rows: readonly Row[]): Map<string, Row> {
  const { of, age } = NEWEST[table];
  const out = new Map<string, Row>();
  for (const r of rows) {
    const other = out.get(of(r));
    if (!other || age(r) > age(other)) out.set(of(r), r);
  }
  return out;
}

async function read(): Promise<Copy> {
  const tables = SYNCED.map(t => db.table(t));
  const rows = await db.transaction('r', tables, () =>
    Promise.all(tables.map(t => t.toArray() as Promise<Row[]>))
  );
  const all: Copy['tables'] = Object.fromEntries(SYNCED.map((t, i) => [t, rows[i]]));
  for (const t of HISTORY) {
    const mine = all[t] as Row[];
    const last = new Set(newest(t, mine).values());
    // of the news also the last answer, when the last look failed
    if (t === 'news')
      for (const r of newest(
        t,
        mine.filter(r => !r.error)
      ).values())
        last.add(r);
    all[t] = [...last];
  }
  return { app: APP, tables: all };
}

async function replace(copy: Copy, check: () => void): Promise<void> {
  const { app, tables } = copy;
  if (app !== APP || !Array.isArray(tables?.baskets))
    throw new Refused('That key is not of Stock Baskets. Nothing here has been changed');
  await db.transaction(
    'rw',
    [...[...KEPT, ...OF_JOB].map(t => db.table(t)), db.notes],
    async () => {
      // two devices can give the same number to different baskets. The first bio stays, so it tells
      const firsts = (rows: Row[]) => {
        const out = new Map<number, Row>();
        for (const r of rows)
          if (!out.has(r.basket_id) || r.id! < out.get(r.basket_id)!.id!) out.set(r.basket_id, r);
        return new Map([...out].map(([id, r]) => [id, JSON.stringify(Object.entries(r).sort())]));
      };
      const [here, there] = [firsts(await db.bios.toArray()), firsts((tables.bios ?? []) as Row[])];
      check(); // the transaction has its lock since the read above
      const stays = (r: Row) =>
        here.has(r.basket_id) && here.get(r.basket_id) === there.get(r.basket_id);

      for (const t of WHOLE) {
        await db.table(t).clear();
        await db.table(t).bulkPut(tables[t] ?? []);
      }
      for (const t of HISTORY) {
        const { of, age } = NEWEST[t];
        const rows = (tables[t] ?? []) as Row[];
        const last = newest(t, rows);
        await db
          .table<Row>(t)
          .filter(r => !stays(r) || !last.has(of(r)) || age(r) >= age(last.get(of(r))!))
          .delete();
        await db.table(t).bulkPut(rows);
      }
      // a job is made for a basket that changes while it runs
      for (const t of ['scans', ...OF_JOB] as const)
        await db
          .table<Row>(t)
          .filter(r => !stays(r))
          .delete();
      // for the backup on the disk
      await db.notes.put({ name: 'changed', value: new Date().toISOString() });
    }
  );
  window.dispatchEvent(new Event(REPLACED));
}

const say = (level: 'INFO' | 'WARNING') => (text: string, error?: unknown) =>
  note('Sync', error instanceof Error ? `${text} ${error.message}` : text, { level });

export const sync = createSync<Copy>({
  // Wealth Atlas is at the same origin, with "sync."
  prefix: 'stock-baskets.sync.',
  apiUrl: import.meta.env.VITE_SYNC_API_URL || undefined,
  appName: 'Stock Baskets',
  schemaVersion: VERSION,
  read,
  replace,
  log: { info: say('INFO'), warn: say('WARNING') },
});

/** Sends what is unsent, else takes what is new. Never throws. */
export const catchUp = () =>
  Promise.race([sync.catchUp(), new Promise(resolve => setTimeout(resolve, PATIENCE))]);

/** A device that syncs and has no runner: it shows and records, and the one with a runner does the rest. */
export const away = () => sync.status().enabled && !codeState().on;

/** For the pages. `on`: this build has a cloud. */
export const state = () => {
  const { keyId, lastSyncAt, conflict, tooLarge, pendingChangeSince, needsRelink } = sync.status();
  return {
    on: Boolean(import.meta.env.VITE_SYNC_API_URL),
    away: away(),
    key: keyId ?? '',
    at: lastSyncAt ?? null,
    unsent: Boolean(pendingChangeSince),
    conflict: conflict
      ? { saved: conflict.remoteUpdatedAt ?? null, since: conflict.pendingSince ?? null }
      : null,
    too_large: tooLarge ?? '',
    relink: needsRelink,
  };
};
