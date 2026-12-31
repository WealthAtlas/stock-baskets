/**
 * Every stock of a market by name, so that a symbol can be found while typing. From the screener of sources.ts, kept in the database and
 * read again when it is a week old. When that doesn't answer, the old list stays in use.
 */
import { db, type Index } from './db';
import { call, note } from './logs';
import { MARKETS, markets, ownSymbol, place, type Market } from './markets';
import { sourcesOf } from './sources';

const WEEK = 7 * 86_400_000;
/** After a failure. */
const AGAIN = 600_000;
const failed = new Map<string, number>();

/** Takes up to 15 seconds when there is no list yet. */
export const allIn = async (m: Market): Promise<Index[]> =>
  await navigator.locks.request(`stock-baskets list ${m.code}`, async () => {
    const old = await db.lists.get(m.code);
    const now = Date.now();
    if (old && (now - old.at < WEEK || now - (failed.get(m.code) ?? 0) < AGAIN)) return old.rows;
    try {
      const { name, all } = sourcesOf(m).screener;
      const rows = await call(
        name,
        `every stock in ${m.code}`,
        () => all(m),
        x => `${x.length} stocks`
      );
      await db.lists.put({ code: m.code, at: now, rows });
      return rows;
    } catch (e) {
      failed.set(m.code, now);
      if (!old) throw e;
      return old.rows;
    }
  });

/** In the markets with these codes, or else the home one, under the symbols of a basket in `home`. */
export async function search(home: Market, typed: string, codes: string[], most = 12) {
  const { market: said, there } = place(home, typed);
  let places = markets.filter(m => (codes.length ? codes : [home.code]).includes(m.code));
  if (said !== home) places = places.filter(m => m === said); // ASME.DE names its market
  places.sort((a, b) => Number(b === home) - Number(a === home));
  const lists: (Index & { in: string })[][] = [];
  let problem: unknown;
  for (const m of places)
    try {
      lists.push((await allIn(m)).map(x => ({ ...x, in: m.code })));
    } catch (e) {
      problem = e; // the other markets can still be searched
    }
  if (problem && !lists.length) throw problem;
  if (problem)
    note('Prices', `A list of stocks is missing: ${String(problem)}`, { level: 'WARNING' });
  // in turn from each market: every list has its largest company first
  const longest = Math.max(0, ...lists.map(x => x.length));
  const mixed = Array.from({ length: longest }, (_, i) =>
    lists.flatMap(x => (i < x.length ? [x[i]] : []))
  ).flat();
  return match(mixed, there, most).map(x => ({
    symbol: ownSymbol(home, MARKETS[x.in], x.symbol),
    name: x.name,
    currency: x.in,
    market: MARKETS[x.in].market,
  }));
}

/** Of a stock whose list is there already, or "". */
export async function nameOf(home: Market, symbol: string): Promise<string> {
  const { market, there } = place(home, symbol);
  const list = await db.lists.get(market.code);
  return list?.rows.find(x => x.symbol === there)?.name ?? '';
}

/** The symbol itself first, then symbols and names that start so, then names with every word typed. Larger companies first. */
export function match<T extends Index>(rows: readonly T[], typed: string, most: number): T[] {
  const want = typed.trim().toLowerCase();
  const words = want.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rank = (x: T) => {
    const symbol = x.symbol.toLowerCase();
    const name = x.name.toLowerCase();
    if (symbol === want) return 0;
    if (symbol.startsWith(want) || name.startsWith(want)) return 1;
    const parts = name.replace(/[-(]/g, ' ').split(/\s+/);
    if (words.every(w => parts.some(p => p.startsWith(w)))) return 2;
    return name.includes(want) || symbol.includes(want) ? 3 : 4;
  };
  return [0, 1, 2, 3].flatMap(r => rows.filter(x => rank(x) === r)).slice(0, most);
}
