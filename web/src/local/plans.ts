/** Reads what `business/today.ts` needs for what to do now in a basket. */
import type { Bounds } from '../business/plan';
import type { Basket as Known } from '../business/today';
import * as store from './store';

/** What belongs in the basket and the user's limits, until they are saved. */
const FIRST = {
  from_bio: true,
  angles: [] as unknown[],
  stocks: 10,
  max_share: 20,
  max_sector: 35,
  min_cash: 5,
  part_shares: false,
  not_covered: [] as string[],
  made_for: '',
};
export type Rules = typeof FIRST;

export async function rulesOf(basketId: number): Promise<Rules> {
  const { filters, sectors, industries, ...saved } = await store.rules(basketId);
  // those of before there were several searches are one
  const one = Object.entries({ filters, sectors, industries }).filter(
    ([, x]) => Array.isArray(x) && x.length
  );
  return { ...FIRST, ...saved, ...(one.length ? { angles: [Object.fromEntries(one)] } : {}) };
}

export async function readPlan(b: store.Basket): Promise<Known> {
  const [events, closes, known, cases, rules] = await Promise.all([
    store.events(b.id),
    store.prices(b.id),
    store.assets(b.id),
    store.cases(b.id),
    rulesOf(b.id),
  ]);
  const { stocks, max_share, max_sector, min_cash, part_shares } = rules;
  const bounds: Bounds = { stocks, max_share, max_sector, min_cash, part_shares };
  return { events, closes, names: new Map([...known].map(([s, a]) => [s, a.name])), cases, bounds };
}
