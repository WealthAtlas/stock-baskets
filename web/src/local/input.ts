/** Reads what a page sends. What was typed comes as text; a wrong or missing value is refused with the name of its field. */
import { Refused } from '../business/changes';
import { isDay, type Day } from '../business/days';

export type Body = Record<string, unknown>;

export function text(x: Body, name: string, otherwise?: string): string {
  const said = x[name] ?? otherwise;
  if (typeof said !== 'string') throw new Refused(`${name}: this is needed`);
  return said;
}

/** Null when it was left empty. */
export function maybeNumber(x: Body, name: string): number | null {
  const said = x[name] ?? null;
  if (said === null) return null;
  const n = typeof said === 'string' && said.trim() ? Number(said) : said;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Refused(`${name}: write a number`);
  return n;
}

export function number(x: Body, name: string, otherwise: number | null = null): number {
  const n = maybeNumber(x, name) ?? otherwise;
  if (n === null) throw new Refused(`${name}: write a number`);
  return n;
}

export function maybeDay(x: Body, name: string): Day | null {
  const said = x[name] ?? null;
  if (said === null) return null;
  if (typeof said !== 'string' || !isDay(said)) throw new Refused(`${name}: write a day`);
  return said;
}

export function dayOf(x: Body, name: string): Day {
  const d = maybeDay(x, name);
  if (d === null) throw new Refused(`${name}: write a day`);
  return d;
}

/** Null when it is not there. */
export function maybeTexts(x: Body, name: string): string[] | null {
  const said = x[name] ?? null;
  if (said !== null && !(Array.isArray(said) && said.every(s => typeof s === 'string')))
    throw new Refused(`${name}: a list of texts is needed`);
  return said;
}

/** It is a part of addresses. */
export function symbolOf(x: Body): string {
  const said = text(x, 'symbol');
  if (!/^[^\s/?#%]+$/.test(said)) throw new Refused('symbol: write it without spaces, / ? # or %');
  return said;
}
