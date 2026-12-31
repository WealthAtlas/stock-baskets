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
/** A dev server has its own: its made-up baskets must never be the copy the live app is offered. */
const PLACE = import.meta.env.DEV ? '/store/stock-baskets-dev' : '/store/stock-baskets';

/** What is here could not be written to the disk before it is replaced. The user may go on without. */
export class Unsaved extends Refused {}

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

/** Also what the user downloads as a file. */
export async function make(): Promise<Backup> {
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

/** What is about to be replaced. Under its own name: else it would be the last backup, the one that "Restore" brings back. */
async function saveReplaced(): Promise<void> {
  const backup = await make();
  if (!backup.tables.baskets.length) return;
  await call(
    'Backup',
    'What is replaced, to the disk',
    () => runner(`${PLACE}/replaced`, backup),
    () => 'written'
  );
}

/**
 * Before the cloud's copy or a file takes the place of what is here. A device without the runner has no disk to write to.
 * `anyway`: the user goes on without. A conflict has no other exit, and a runner that is away must not keep it shut.
 */
export async function saveBeforeReplacing(anyway: boolean): Promise<void> {
  if (!codeState().on || anyway) return;
  await saveReplaced().catch((e: Error) => {
    throw new Unsaved(`What is here could not be backed up first: ${e.message}`);
  });
}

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
    return { at, backup: checked(value, 'The last backup') };
  } catch (e) {
    if (e instanceof NoAnswer && e.status === 404) return null;
    throw e;
  }
}

function checked(x: unknown, what: string): Backup {
  const { app, version, tables } = (x ?? {}) as Partial<Backup>;
  if (app !== 'stock-baskets' || !tables || !Array.isArray(tables.baskets))
    throw new Refused(`${what} is not one of this app`);
  if (!version || version > VERSION) throw new Refused(`${what} is of a newer version of this app`);
  return { app, version, tables };
}

/**
 * Puts the backup of `at` in the place of everything. What was there is written to the disk first, and when that fails nothing is
 * restored. `at` is what the user agreed to: a newer one may have been saved since.
 */
export async function restore(at: string): Promise<void> {
  const changed = await value('changed');
  const found = await last();
  if (found?.at !== at) throw new Refused('There is a newer backup now. Look again, then restore');
  await saveReplaced();
  await put(found.backup, { at, changed });
  note('Backup', `Restored the one of ${at}`);
}

/** Puts a downloaded file in the place of everything but the command that runs Claude on this Mac, which no file may choose. */
export async function restoreFile(file: unknown, anyway: boolean): Promise<void> {
  const changed = await value('changed');
  const { tables, ...rest } = checked(file, 'This file');
  await saveBeforeReplacing(anyway);
  await put({ ...rest, tables: { ...tables, settings: await db.settings.toArray() } }, { changed });
  note('Backup', 'Restored a file');
}

/** All of it or nothing. `at`: when it was written to the disk; a file was not. `changed`: the last change that the user knew of. */
export async function put(
  { tables }: Backup,
  { at, changed }: { at?: string; changed?: string | null } = {}
): Promise<void> {
  await db.transaction(
    'rw',
    [...[...KEPT, ...OF_JOB].map(t => db.table(t)), db.notes],
    async () => {
      if (changed !== undefined && (await value('changed')) !== changed)
        throw new Refused('Something changed meanwhile. Try again');
      for (const t of KEPT) {
        await db.table(t).clear();
        await db.table(t).bulkAdd(tables[t] ?? []);
      }
      for (const t of OF_JOB) await db.table(t).clear(); // it was for what is gone now
      await db.notes.clear();
      if (at) await db.notes.put({ name: 'backed_up', value: at });
      sync.markChanged(); // for the other devices, or a pull would take the restored data away
    }
  );
  sync.schedulePush();
}
