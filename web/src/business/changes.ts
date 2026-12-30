/** What may be recorded in a basket. Events that could not have happened are refused, with the reason. */
import type { Day } from './days';
import { Book, sorted, TINY, type Event } from './growth';
import { amount, plain, spoken } from './text';

/** Cash this little below 0 is rounding. */
export const CENT = 0.005;

/** The change is not saved. The text is for the user. */
export class Refused extends Error {}

/** A buy costs more than the capital that is free. Nothing is saved until the user agrees to add what is missing. */
export class Short extends Refused {
  constructor(
    readonly missing: number,
    day: Day
  ) {
    super(`The buy costs ${amount(missing)} more than the cash that was free on ${spoken(day)}`);
  }
}

/** Goes through all events in order, so it also finds a later event that a correction made impossible. */
export function check(events: readonly Event[], today: Day): void {
  const book = new Book();
  const seen = new Set<string>();
  for (const e of sorted(events)) {
    const on = spoken(e.day);
    if (e.day > today) throw new Refused(`${on} is in the future`);
    if (!(e.amount > 0) && e.kind !== 'split') throw new Refused('The amount must be more than 0');
    if (!(e.quantity > 0) && ['buy', 'sell', 'split'].includes(e.kind))
      throw new Refused('The quantity must be more than 0');
    const held = book.held.get(e.symbol) ?? 0;
    if (e.kind === 'sell' && e.quantity > held + TINY)
      throw new Refused(
        `${on}: ${plain(e.quantity)} ${e.symbol} sold, but only ${plain(held)} held that day`
      );
    if (e.kind === 'dividend' && !seen.has(e.symbol))
      throw new Refused(`${on}: a dividend from ${e.symbol}, which was not bought by then`);
    if (e.kind === 'buy') seen.add(e.symbol);
    const before = book.cash;
    book.add(e);
    // no mutate: half a cent is rounding, on either side
    if (book.cash < -CENT) {
      const what = e.kind === 'money_out' ? 'taken out' : 'spent';
      throw new Refused(
        `${on}: ${amount(e.amount)} ${what}, but only ${amount(before)} cash in the basket`
      );
    }
  }
}

/** What must come in on the day of `buy` (one of `events`) to pay for it. Cash that a later event spends is not free. */
export function missingCash(events: readonly Event[], buy: Event): number {
  const book = new Book();
  let lowest = 0;
  let bought = false;
  for (const e of sorted(events)) {
    book.add(e);
    bought ||= e.id === buy.id;
    if (bought) lowest = Math.min(lowest, book.cash);
  }
  // no mutate: half a cent is rounding, on either side
  return lowest < -CENT ? -lowest : 0;
}
