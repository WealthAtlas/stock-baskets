/** Reads what `business/today.ts` needs for what to do now in a basket. */
import type { Angle } from '../advisor/rules';
import type { Bounds } from '../business/plan';
import type { Basket as Known } from '../business/today';
import * as store from './store';

/** What belongs in the basket and the user's limits, until they are saved. */
export const FIRST = {
  /** Claude sets the searches when a scan starts; false: they are the user's own, one search */
  from_bio: true,
  angles: [] as Angle[],
  stocks: 10,
  max_share: 20,
  max_sector: 35,
  min_cash: 5,
  part_shares: false,
  /** what the bio asks and no filter can check */
  not_covered: [] as string[],
  /** the bio and the holdings that Claude's searches were made for: see `mark` in finder.ts */
  made_for: '',
};
export type Rules = typeof FIRST;

/** What was saved of a search, whole. */
export const angleOf = (x: Partial<Angle>): Angle => ({
  name: x.name ?? 'Your filters',
  why: x.why ?? '',
  filters: (x.filters ?? []).map(f => ({
    field: f.field,
    min: f.min ?? null,
    max: f.max ?? null,
    why: f.why ?? '',
  })),
  sectors: x.sectors ?? [],
  industries: x.industries ?? [],
});

export async function rulesOf(basketId: number): Promise<Rules> {
  const { filters, sectors, industries, ...saved } = await store.rules(basketId);
  // those of before there were several searches are one
  const one = [filters, sectors, industries].some(x => Array.isArray(x) && x.length);
  const old = { filters, sectors, industries } as Partial<Angle>;
  const x: Rules = { ...FIRST, ...saved, ...(one ? { angles: [old as Angle] } : {}) };
  return { ...x, angles: x.angles.map(angleOf) };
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
