/** Prices that the user uploads or pastes: a day and a price on each line. */
import { Refused } from './changes';
import { isDay, type Day } from './days';

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** The cells of one line, where a cell with a comma in it is between quotes. */
const cellsOf = (line: string) =>
  [...line.matchAll(/(?:^|,)\s*(?:"([^"]*)"\s*(?=,|$)|([^,]*))/g)].map(m => (m[1] ?? m[2]).trim());

/** One wrong line refuses all of it. A day without a price is null: take out what was saved for it. */
export function read(text: string): Map<Day, number | null> {
  const out = new Map<Day, number | null>();
  const lines = text
    .replace(/^\ufeff+/, '')
    .split(/\r\n|\r|\n/)
    .filter(x => x.trim());
  if (lines.length && !/\d/.test(lines[0])) lines.shift(); // the names of the columns
  for (const line of lines) {
    const [day, typed, ...more] = cellsOf(line.replace(/[;\t]/g, ','));
    const digits = typed?.replaceAll(',', '');
    if (!isDay(day) || typed === undefined || more.length || (typed && !NUMBER.test(digits)))
      throw new Refused(`Can't read '${line.trim()}'. Write each line as 2026-12-29, 1234.50`);
    const price = typed ? Number(digits) : null;
    if (price !== null && !(Number.isFinite(price) && price > 0))
      throw new Refused(`The price on ${day} must be more than 0`);
    if (out.has(day)) throw new Refused(`${day} is there twice`);
    out.set(day, price);
  }
  if (!out.size) throw new Refused('There are no prices in it');
  return out;
}
