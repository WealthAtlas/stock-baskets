/**
 * What Claude does for a basket takes minutes, and the page may be closed or loaded again in them. So a job is a row in the
 * database, and so is everything it gets from outside. When it is run again, from its start, it takes what is there and asks only
 * for the rest.
 */
import { Refused } from '../business/changes';
import { db, type JobCheck, type JobRow } from './db';
import { note } from './logs';
import { write } from './store';

/** What a job read is then too old to go on with. */
const OLD = 6 * 3_600_000;

export interface Run {
  id: number;
  symbol: string;
  /** Says how far it is. */
  step: (text: string) => void;
  /** Shows each stock with its answer, before all is saved. */
  tell: (checks: JobCheck[]) => void;
  /** The answer of `ask`, also when an earlier run of this job got it. */
  once: <T>(key: string, ask: () => Promise<T>) => Promise<T>;
  /** Forgets one. */
  forget: (key: string) => Promise<void>;
}
/** For a question of a page that waits for it. */
export const ONLY_NOW: Pick<Run, 'once' | 'forget'> = {
  once: (_, ask) => ask(),
  forget: () => Promise.resolve(),
};

const work = {
  scan: () => import('./finder').then(x => x.scan),
  analysis: () => import('./finder').then(x => x.analyze),
  check: () => import('./finder').then(x => x.checkOne),
  news: () => import('./news').then(x => x.readAll),
} satisfies Record<JobRow['what'], () => Promise<(run: Run) => Promise<void>>>;

/** How far Claude is with a basket, or why the last one failed. */
export async function show(id: number) {
  const { running = false, step = '', error = '', checks = [] } = (await db.jobs.get(id)) ?? {};
  return { running, step: running ? step : '', error, checks: running ? checks : [] };
}

export async function start(id: number, what: JobRow['what'], symbol = ''): Promise<void> {
  await write(async () => {
    if ((await db.jobs.get(id))?.running)
      throw new Refused('Claude is working on this basket already');
    await db.answers.where('basket_id').equals(id).delete();
    const began = Date.now();
    const step = 'Starting';
    await db.jobs.put({
      basket_id: id,
      what,
      symbol,
      began,
      running: true,
      step,
      error: '',
      saved: false,
    });
  }, false);
  void goOn();
}

/** Inside `write`, with what the job found: it is saved once, however often the job is run. */
export async function saved(id: number): Promise<void> {
  if (!(await db.jobs.get(id))) throw new Refused('The basket was deleted meanwhile');
  await db.jobs.update(id, { saved: true });
}

/** Every job that no open tab is running. */
export async function goOn(): Promise<void> {
  for (const { basket_id, running } of await db.jobs.toArray())
    if (running)
      void navigator.locks.request(
        `stock-baskets job ${basket_id}`,
        { ifAvailable: true },
        async lock => {
          if (lock) await run(basket_id);
        }
      );
}

async function run(id: number): Promise<void> {
  const job = await db.jobs.get(id);
  if (!job?.running) return; // another tab finished it
  const name = (await db.baskets.get(id))?.name ?? '';
  let error = '';
  try {
    if (!job.saved) {
      if (Date.now() - job.began > OLD)
        throw new Refused('The page was closed before it was done. Start it again');
      const what = await work[job.what]();
      await what({
        id,
        symbol: job.symbol,
        step: text => {
          void db.jobs.update(id, { step: text });
          if (!/^(Read|Claude checked) /.test(text)) note('Scans', `${name}: ${text}`);
        },
        tell: checks => void db.jobs.update(id, { checks }),
        once: async <T>(key: string, ask: () => Promise<T>) => {
          const had = await db.answers.get([id, key]);
          if (had) return had.value as T;
          const value = await ask();
          await db.answers.put({ basket_id: id, key, value });
          return value;
        },
        forget: key => db.answers.delete([id, key]),
      });
    }
  } catch (e) {
    error = (e as Error).message || String(e);
    note('Scans', `${name}: ${error}`, { level: 'ERROR', response: (e as Error).stack });
  }
  await db.answers.where('basket_id').equals(id).delete();
  await db.jobs.update(id, { running: false, error });
}
