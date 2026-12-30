/** A day as 2026-12-29: in order as text, and without a time zone. */
export type Day = string;

const MS = 86_400_000;

export const addDays = (day: Day, n: number): Day =>
  new Date(Date.parse(day) + n * MS).toISOString().slice(0, 10);

export const daysBetween = (from: Day, to: Day) => (Date.parse(to) - Date.parse(from)) / MS;

/** False for 2026-02-30 too. */
export function isDay(x: string): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(x)) return false;
  const at = Date.parse(x);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(x);
}

/** How many of `days`, which are in order, are on `day` or before it. */
export function countUntil(days: readonly Day[], day: Day): number {
  let low = 0;
  let high = days.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (days[middle] <= day) low = middle + 1;
    else high = middle;
  }
  return low;
}

export const inOrder = (days: Iterable<Day>): Day[] => [...days].sort();
