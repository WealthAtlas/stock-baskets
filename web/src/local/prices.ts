/** Fills in the prices that are missing. One that is saved for a past day never changes; when a script fails, all saved ones stay. */
import { addDays, type Day } from '../business/days';
import { call } from './logs';
import { MARKETS, markets, place, todayIn } from './markets';
import { run } from './scripts';
import { saveFailure, savePrices, sources, type Source } from './store';
import { away } from './sync';

/** Asked again each time: a price or a split that the source published late. */
const OVERLAP = 7;
const AT_ONCE = 4;

/** All of it the first time, or when an earlier day is needed than ever asked for. After that only what is new. */
export function askFrom(s: Source): Day {
  if (s.asked_from === null || s.last === null || s.asked_from > s.needed) return s.needed;
  const late = addDays(s.last, -OVERLAP);
  return late > s.needed ? late : s.needed;
}

async function fetchOne(s: Source, again: boolean): Promise<void> {
  const all = again && s.basket_id !== 0;
  const since = all ? s.needed : askFrom(s);
  // an index can be of any market: a day is over when it is over in all
  const days = s.basket_id
    ? [todayIn(place(MARKETS[s.currency], s.symbol).market)]
    : markets.map(m => todayIn(m)).sort();
  const today = days[0];
  const until = days[days.length - 1];
  try {
    const answer = await call(
      'Prices',
      `${s.symbol} from ${since}`,
      () => run(s.script, since, until, s.currency),
      a => {
        const got = Object.keys(a.prices).sort();
        return `${got.length} days, the last ${got[got.length - 1]}`;
      }
    );
    await savePrices(s, since, answer, today, all);
  } catch (e) {
    await saveFailure(s, (e as Error).message);
  }
}

/**
 * Every asset and index; or the assets of one basket, or one asset, with the indexes. One at a time, over all tabs.
 * `again` puts the script's answer in the place of all that it gave before, for a script that was wrong.
 */
export async function refresh(basketId?: number, symbol?: string, again = false): Promise<void> {
  if (away()) return; // the device with the runner does it, and a failure saved here would be sent to it
  await navigator.locks.request('stock-baskets prices', async () => {
    const wanted = (await sources()).filter(
      s =>
        !s.basket_id ||
        ((basketId === undefined || basketId === s.basket_id) &&
          (symbol === undefined || symbol === s.symbol))
    );
    const next = async (): Promise<void> => {
      for (let s = wanted.shift(); s; s = wanted.shift()) await fetchOne(s, again);
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
  });
}
