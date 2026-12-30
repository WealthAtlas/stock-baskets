/** What the Logs page shows. A fault in logging never stops the work: nothing here throws. */
import { addDays, type Day } from '../business/days';
import { db, type LogRow } from './db';

const KEEP_DAYS = 14;
/** Characters kept of a request or a response. */
const MOST = 20_000;
export const SOURCES = [
  'UI',
  'Claude',
  'Scans',
  'Prices',
  'Yahoo',
  'Alerts',
  'Backup',
  'Sync',
] as const;
export type Source = (typeof SOURCES)[number];

/** On this Mac. */
const dayOf = (at: Date): Day => new Intl.DateTimeFormat('en-CA').format(at);

function short(x: unknown): string | null {
  if (x === undefined || x === null || x === '') return null;
  const s = typeof x === 'string' ? x : JSON.stringify(x);
  return s.length <= MOST ? s : `${s.slice(0, MOST)}… (${s.length} characters)`;
}

let cleaned: Day | null = null;

export async function note(
  source: Source,
  text: string,
  more: {
    level?: LogRow['level'];
    ms?: number;
    request?: unknown;
    response?: unknown;
    at?: string;
  } = {}
): Promise<void> {
  try {
    const at = more.at ? new Date(more.at) : new Date();
    const today = dayOf(new Date());
    await db.logs.add({
      day: dayOf(at),
      at: at.toISOString(),
      level: more.level ?? 'INFO',
      source,
      text,
      ms: more.ms === undefined ? null : Math.round(more.ms),
      request: short(more.request),
      response: short(more.response),
    });
    if (cleaned !== today) {
      cleaned = today;
      await db.logs.where('day').below(addDays(today, -KEEP_DAYS)).delete();
    }
  } catch {
    /* the work goes on without this row */
  }
}

/** Runs `ask`, a call to an outside service, and logs it: `say` picks what is worth keeping of the answer. */
export async function call<T>(
  source: Source,
  what: string,
  ask: () => Promise<T>,
  say: (answer: T) => string,
  request?: unknown
): Promise<T> {
  const start = performance.now();
  try {
    const out = await ask();
    void note(source, `${what}: ${say(out)}`, { ms: performance.now() - start, request });
    return out;
  } catch (e) {
    const text = `${what}: failed, ${(e as Error).message}`;
    void note(source, text, { level: 'WARNING', ms: performance.now() - start, request });
    throw e;
  }
}

/** The newest `limit` rows of a day that fit, and how many fit in all. */
export async function show(x: {
  day: Day | null;
  source: string;
  problems: boolean;
  q: string;
  limit: number;
}) {
  const today = dayOf(new Date());
  const q = x.q.toLowerCase();
  const all = await db.logs
    .where('day')
    .equals(x.day ?? today)
    .toArray();
  const found = all
    .filter(
      r =>
        (!x.source || r.source === x.source) &&
        (!x.problems || r.level !== 'INFO') &&
        r.text.toLowerCase().includes(q)
    )
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.id - a.id));
  const days = (await db.logs.orderBy('day').uniqueKeys()) as Day[];
  return {
    days: [...new Set([today, ...days])].sort().reverse(),
    sources: SOURCES,
    total: found.length,
    rows: found.slice(0, x.limit).map(({ request, response, ...r }) => ({
      ...r,
      more: Boolean(request || response),
    })),
  };
}

/** One whole row, with its request and response. */
export async function row(id: number): Promise<LogRow> {
  const found = await db.logs.get(id);
  if (!found) throw new Error('There is no such log row');
  return found;
}
