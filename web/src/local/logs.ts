/** What the Logs page shows, for debugging live: in the memory of this tab only, and gone when it is loaded again. */

/** Rows kept; the oldest go first. */
const KEEP = 1000;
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

export interface LogRow {
  id: number;
  at: string;
  level: 'INFO' | 'WARNING' | 'ERROR';
  source: Source;
  text: string;
  ms: number | null;
  request: string | null;
  response: string | null;
}

let rows: LogRow[] = [];
let last = 0;

function short(x: unknown): string | null {
  if (x === undefined || x === null || x === '') return null;
  let s: string;
  try {
    s = typeof x === 'string' ? x : (JSON.stringify(x) ?? String(x));
  } catch {
    s = String(x); // a fault in logging never stops the work
  }
  return s.length <= MOST ? s : `${s.slice(0, MOST)}… (${s.length} characters)`;
}

export function note(
  source: Source,
  text: string,
  more: { level?: LogRow['level']; ms?: number; request?: unknown; response?: unknown } = {}
): void {
  rows.push({
    id: ++last,
    at: new Date().toISOString(),
    level: more.level ?? 'INFO',
    source,
    text,
    ms: more.ms === undefined ? null : Math.round(more.ms),
    request: short(more.request),
    response: short(more.response),
  });
  if (rows.length > KEEP) rows = rows.slice(-KEEP);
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
    note(source, `${what}: ${say(out)}`, { ms: performance.now() - start, request });
    return out;
  } catch (e) {
    const text = `${what}: failed, ${(e as Error).message}`;
    note(source, text, { level: 'WARNING', ms: performance.now() - start, request });
    throw e;
  }
}

export const clear = (): void => {
  rows = [];
};

/** Newest first. */
export function show(x: { source: string; problems: boolean; q: string }) {
  const q = x.q.toLowerCase();
  const found = rows.filter(
    r =>
      (!x.source || r.source === x.source) &&
      (!x.problems || r.level !== 'INFO') &&
      r.text.toLowerCase().includes(q)
  );
  return {
    sources: SOURCES,
    rows: found.reverse().map(({ request, response, ...r }) => ({
      ...r,
      more: Boolean(request || response),
    })),
  };
}

/** One whole row, with its request and response. */
export function row(id: number): LogRow {
  const found = rows.find(r => r.id === id);
  if (!found) throw new Error('This row is too old: only the last ones are kept');
  return found;
}
