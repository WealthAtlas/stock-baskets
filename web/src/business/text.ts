/** Figures and days inside a sentence, such as why something was refused. What a page shows by itself is formatted in api.ts. */
import type { Day } from './days';

const cents = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const six = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6, useGrouping: false });
const round = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0, useGrouping: false });

/** 1,234.50 */
export const amount = (x: number) => cents.format(x);

/** 12.5: up to 6 digits, and never less than whole */
export const plain = (x: number) => (Math.abs(x) < 1e6 ? six : round).format(x);

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

/** 29 Dec 2026 */
export function spoken(day: Day): string {
  const [year, month, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[month - 1]} ${year}`;
}
