/**
 * Copies of the whole database on the Mac's disk, through the wealth-runner: Chrome's storage is the only other one. The runner
 * keeps the last 10, and the last of each of 30 days.
 */
import { Refused } from '../business/changes';
import { db, KEPT, OF_JOB } from './db';
import { call, note } from './logs';
import { codeState, NoAnswer, runner } from './net';
import { now } from './store';
import { sync } from './sync';

/** Of the tables: the version of db.ts. */
const VERSION = 1;
const DAY = 86_400_000;
const PLACE = '/store/stock-baskets';

export interface Backup {
  app: 'stock-baskets';
  version: number;
  tables: Record<string, object[]>;
}

const value = async (name: 'changed' | 'backed_up' | 'backup_error') =>
  (await db.notes.get(name))?.value ?? null;

export async function state() {
  const [empty, changed, backed_up, error] = await Promise.all([
    db.baskets.count().then(n => n === 0),
    value('changed'),
    value('backed_up'),
    value('backup_error'),
  ]);
  return { empty, changed, backed_up, error: error || '' };
}

async function make(): Promise<Backup> {
  const tables = KEPT.map(t => db.table(t));
  // of one moment
  const rows = await db.transaction('r', tables, () =>
    Promise.all(tables.map(t => t.toArray() as Promise<object[]>))
  );
  return {
    app: 'stock-baskets',
    version: VERSION,
    tables: Object.fromEntries(KEPT.map((t, i) => [t, rows[i]])),
  };
}

/** An empty database is never written: it would become the last backup. */
export async function save(): Promise<void> {
  const at = now(); // before it is read: a change that comes meanwhile is for the next one
  try {
    const backup = await make();
    if (!backup.tables.baskets.length) return;
    await call(
      'Backup',
      'To the disk',
      () => runner(PLACE, backup),
      () => 'written'
    );
    await db.notes.bulkPut([
      { name: 'backed_up', value: at },
      { name: 'backup_error', value: '' },
    ]);
  } catch (e) {
    await db.notes.put({ name: 'backup_error', value: (e as Error).message });
    throw e;
  }
}

/** Before the cloud's copy takes the place of what is here. A device without the runner has no disk to write to. */
export const saveBeforeReplacing = async () => {
  if (codeState().on) await save();
};

/** After a change of the user, and once a day for the prices. */
export async function saveWhenDue(): Promise<void> {
  const { empty, changed, backed_up } = await state();
  if (empty) return;
  if (!backed_up || (changed && changed > backed_up) || Date.now() - Date.parse(backed_up) > DAY)
    await save().catch(() => undefined); // the page says so, see `state`
}

/** The last one on the disk. */
export async function last(): Promise<{ at: string; backup: Backup } | null> {
  try {
    const { at, value } = await runner<{ at: string; value: unknown }>(PLACE);
    return { at, backup: checked(value) };
  } catch (e) {
    if (e instanceof NoAnswer && e.status === 404) return null;
    throw e;
  }
}

function checked(x: unknown): Backup {
  const { app, version, tables } = (x ?? {}) as Partial<Backup>;
  if (app !== 'stock-baskets' || !tables || !Array.isArray(tables.baskets))
    throw new Refused('The last backup is not one of this app');
  if (!version || version > VERSION)
    throw new Refused('The last backup is of a newer version of this app');
  return { app, version, tables };
}

/** Puts the last backup in the place of everything. What was there is written to the disk first. */
export async function restore(): Promise<{ at: string }> {
  const found = await last();
  if (!found) throw new Refused('There is no backup yet');
  if (!(await state()).empty) await save();
  await put(found.backup);
  void note('Backup', `Restored the one of ${found.at}`);
  return { at: found.at };
}

/** All of it or nothing. */
export async function put({ tables }: Backup): Promise<void> {
  await db.transaction(
    'rw',
    [...[...KEPT, ...OF_JOB].map(t => db.table(t)), db.notes],
    async () => {
      for (const t of KEPT) {
        await db.table(t).clear();
        await db.table(t).bulkAdd(tables[t] ?? []);
      }
      for (const t of OF_JOB) await db.table(t).clear(); // it was for what is gone now
      await db.notes.clear();
      await db.notes.put({ name: 'backed_up', value: now() });
      sync.markChanged(); // for the other devices, or a pull would take the restored data away
    }
  );
  sync.schedulePush();
}
