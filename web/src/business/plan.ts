/**
 * What to do now with each stock of a basket: worked out again at every look, from today's prices, what is held, and the case of
 * each stock (case.ts). Claude's part is in the case: how much a stock deserves and at which prices. Code turns it into shares
 * and amounts, and keeps the user's limits.
 *
 * Only a check that says "broken", with a source, says sell. A price that is reached says look: the news decides, and there are
 * days for it.
 */
import { proven, reached, type Case, type Why } from './case';
import { daysBetween, inOrder, type Day } from './days';
import { volatility, YEAR, type Moves } from './ranking';
import { plain, spoken } from './text';

/** Of the basket: a smaller trade costs more than it mends. */
const SMALL = 0.02;
const TINY = 1e-9;
/** A check from more days ago is too old to buy on. */
const FRESH = 14;
/** Held for fewer days, a stock makes no way for a better one: changing at once costs fees for no new fact. */
export const SETTLE_IN = 30;
/** For so many days a doubt asks for a look; after that it is known, and waits for the review day. */
const NEW_DOUBT = 3;
export const ORDER = ['sell', 'trim', 'look', 'more', 'buy', 'wait', 'hold', 'skip'] as const;
export type Verdict = (typeof ORDER)[number];
export const TO_DO: readonly Verdict[] = ORDER.slice(0, 5);

/** The user's. In % of the basket, except the first and the last. */
export interface Bounds {
  stocks: number;
  max_share: number;
  max_sector: number;
  min_cash: number;
  /** the broker sells parts of a share */
  part_shares: boolean;
}

/** In the basket: held, or followed with a quantity of 0. The price is in the basket's currency. */
export interface Stock {
  symbol: string;
  name: string;
  quantity: number;
  value: number | null;
  growth: number | null;
  price: number | null;
  /** the price is from too long ago to act on */
  old: boolean;
  /** held since */
  since: Day | null;
  /** what one of today's shares cost on the day of the check */
  checked_price: number | null;
  case: Case | null;
}

export interface Line {
  symbol: string;
  name: string;
  sector: string;
  held: boolean;
  verdict: Verdict;
  reason: string;
  price: number | null;
  growth: number | null;
  /** held for */
  days: number | null;
  /** % */
  share_now: number | null;
  share_after: number | null;
  /** to buy or sell */
  quantity: number | null;
  amount: number | null;
  /** how far the price is from it, % */
  to_sell_price: number | null;
  /** money lost from here if it is sold at its sell price; unknown when it is under it already */
  at_risk: number | null;
  /** what asks for the user: for the alerts (alerts.ts) */
  causes: Why[];
  /** there is a price to act on */
  price_known: boolean;
}

export interface Plan {
  lines: Line[];
  /** % of the basket, over all with a sell price */
  at_risk: number | null;
  /** held, so the figure above leaves them out */
  no_sell_price: string[];
  /** the same: how far these still fall is not known */
  past_sell_price: string[];
}

/** Shares and money, below 0 for a sale. */
interface Trade {
  quantity: number;
  amount: number;
}
type Trades = ReadonlyMap<string, Trade>;

const sum = (xs: Iterable<number>) => [...xs].reduce((a, b) => a + b, 0);
const sectorOf = (s: Stock) => s.case?.sector ?? '';
const worth = (s: Stock) => s.value ?? 0;
/** A price to act on. */
const priceNow = (s: Stock) => (s.old ? null : s.price);
const held = (s: Stock) => s.quantity > 0;

/** Too long ago to buy on: the user may trade on it only after another check. */
export const isStale = (c: Case, today: Day) => daysBetween(c.day, today) > FRESH;

/** Claude found that the reason for holding it is gone, and shows where. */
const broken = (s: Stock) => s.case?.verdict === 'broken' && proven(s.case);

/** Why the user should look at a held stock, each with its cause. No cause: nothing happened, so it is no alert. */
function doubts(s: Stock, today: Day): Why[] {
  const c = s.case;
  if (s.price === null) return [['', 'It has no price']];
  const out: Why[] = s.old ? [['no_prices', 'Its price is old']] : [];
  if (!c) return [...out, ['', 'Not checked yet']];
  out.push(...reached(c, priceNow(s), today));
  if (c.verdict === 'broken')
    out.push(['unproven', 'Claude says the reason for it is gone, without a source']);
  // a doubt from the daily news is told, also when there was one before
  else if (c.verdict === 'unclear')
    out.push([c.heard ? `news ${c.heard}` : 'unclear', `Claude is unsure: ${c.summary}`]);
  else if (c.error) out.push(['', `The last check failed (${c.error})`]);
  else if (!c.verdict) out.push(['', 'Not checked yet']);
  // said before it was bought
  else if (c.verdict === 'wait' || c.verdict === 'skip')
    out.push(['against', `Claude spoke against buying it: ${c.summary}`]);
  if (c.share === 0)
    out.push(['no_place', `Something better could take its place: ${c.share_why}`]);
  return out;
}

/** A doubt that the user has had days to see, with a day on which to look again. */
const isKnown = (cause: string, c: Case, today: Day) =>
  (cause === 'unclear' || cause.startsWith('news ')) &&
  c.review !== null &&
  daysBetween(c.day, today) >= NEW_DOUBT;

const sentences = (some: readonly string[]) => some.map(x => x.replace(/\.$/, '')).join('. ');

interface Instead {
  verdict: Verdict;
  cause: string;
  reason: string;
}

/** What to do instead of buying a followed stock, the cause if it asks for the user, and why; or null. */
function notNow(s: Stock, today: Day): Instead | null {
  const c = s.case;
  const now = priceNow(s);
  const wait = (reason: string): Instead => ({ verdict: 'wait', cause: '', reason });
  const skip = (reason: string): Instead => ({ verdict: 'skip', cause: '', reason });
  if (!c || (!c.verdict && !c.error)) return wait('Not checked yet');
  if (c.verdict === 'skip' || c.verdict === 'broken') return skip(c.summary);
  if (c.share === 0) return skip(`Claude gives it no place in the basket: ${c.share_why}`);
  if (c.error) return wait(`The last check failed (${c.error})`);
  if (c.review !== null && c.review <= today)
    return { verdict: 'look', cause: 'review', reason: 'Its review day has come' };
  if (now === null) return wait(s.price === null ? 'It has no price' : 'Its price is old');
  if (c.verdict === 'wait' || c.verdict === 'unclear') {
    if (c.buy_at === null || now > c.buy_at) return wait(c.summary);
    const reason = `It is at the price to buy at, and Claude said wait: ${c.summary}`;
    return { verdict: 'look', cause: 'buy_at', reason };
  }
  if (c.sell_below !== null && now <= c.sell_below)
    return wait('It fell under its sell price before it was bought');
  if (c.buy_at !== null && now > c.buy_at) return wait('Over the price to buy at');
  if (c.share === null) return wait('It has no share of the basket yet');
  return null;
}

/** Without a known value of the basket there are verdicts and no amounts. */
export function decide(
  stocks: readonly Stock[],
  cash: number,
  value: number | null,
  bounds: Bounds,
  today: Day
): Plan {
  const whole = value ?? 0;
  const own = stocks.filter(held);
  const kept = own.filter(s => !broken(s));
  /** A better stock can't be bought beside it: no place, no cash to spare, or no room in its sector. */
  const isFull = (s: Stock) =>
    kept.length >= bounds.stocks ||
    cash < (whole * bounds.min_cash) / 100 + SMALL * whole ||
    (Boolean(sectorOf(s)) &&
      sum(kept.filter(x => sectorOf(x) === sectorOf(s)).map(worth)) >
        (whole * bounds.max_sector) / 100 - SMALL * whole);
  /** Claude gives it nothing: is that a reason to look? The user's own 0 always is. */
  const makesWay = (s: Stock) =>
    s.case?.by === 'you' ||
    (whole > 0 && isFull(s) && s.since !== null && daysBetween(s.since, today) >= SETTLE_IN);
  const trades = new Map<string, Trade>();
  const cut = whole ? cuts(kept, whole, bounds) : new Map<string, number>();
  for (const s of whole ? own : []) {
    const price = s.price ?? 0;
    const over = cut.get(s.symbol);
    const quantity = broken(s) ? s.quantity : over ? part(s.quantity, over / price) : 0;
    if (quantity) trades.set(s.symbol, { quantity: -quantity, amount: -quantity * price });
  }
  const whyNot = new Map<string, Instead>();
  for (const s of stocks) {
    const no = held(s) ? null : notNow(s, today);
    if (no) whyNot.set(s.symbol, no);
  }
  const wanted = stocks.filter(s => !held(s) && !whyNot.has(s.symbol));
  const unknown =
    value === null ? 'The value of the basket is unknown' : 'The basket has no money yet';
  const { bought, refused, ask } = whole
    ? buys(kept, wanted, trades, cash, whole, bounds, today)
    : {
        bought: new Map<string, Trade>(),
        refused: new Map(wanted.map(s => [s.symbol, unknown])),
        ask: new Map<string, string>(),
      };
  for (const [symbol, trade] of bought) trades.set(symbol, trade);
  for (const [symbol, reason] of refused)
    whyNot.set(symbol, { verdict: 'wait', cause: '', reason });
  for (const s of wanted) {
    const reason = ask.get(s.symbol);
    // its price has come, which is told; that a check got old is not
    const cause = s.case?.buy_at == null ? '' : 'buy_at';
    if (reason) whyNot.set(s.symbol, { verdict: 'look', cause, reason });
  }

  const cashAfter = cash - sum([...trades.values()].map(t => t.amount));
  const after = new Map(
    stocks.map(s => [s.symbol, broken(s) ? 0 : worth(s) + (trades.get(s.symbol)?.amount ?? 0)])
  );
  const wholeAfter = sum(after.values()) + cashAfter;
  const lines = stocks.map(s => {
    const line = held(s)
      ? ofHeld(s, cut, trades, ask, bounds, whole, today, makesWay(s))
      : ofFollowed(s, whyNot);
    const trade = trades.get(s.symbol);
    if (trade) {
      line.quantity = Math.abs(trade.quantity);
      line.amount = Math.abs(trade.amount);
    }
    if (whole) {
      line.share_now = (worth(s) / whole) * 100;
      line.share_after = wholeAfter > 0 ? (after.get(s.symbol)! / wholeAfter) * 100 : null;
    }
    return line;
  });
  const size = (x: Line) => x.amount || x.share_now || 0;
  lines.sort(
    (a, b) =>
      ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict) ||
      size(b) - size(a) ||
      (a.symbol < b.symbol ? -1 : 1)
  );
  const mine = lines.filter(x => x.held);
  const risks = mine.map(x => x.at_risk).filter(x => x !== null);
  const past = mine.filter(x => x.to_sell_price !== null && x.to_sell_price >= 0);
  const known = whole && (risks.length || !own.length);
  return {
    lines,
    at_risk: known ? (sum(risks) / whole) * 100 : null,
    no_sell_price: mine.filter(x => x.at_risk === null && !past.includes(x)).map(x => x.symbol),
    past_sell_price: past.map(x => x.symbol),
  };
}

/** How many shares to sell to get rid of `wanted` and never of all: whole ones, unless part shares are held. 0 when that can't be. */
function part(has: number, wanted: number): number {
  if (!Number.isInteger(has)) return Math.min(Math.round(wanted * 1e6) / 1e6, has);
  return Math.min(Math.ceil(wanted - TINY), has - 1);
}

/** The money to take out of what is over a limit of the user. What is only over Claude's share runs on: cutting winners costs fees. */
function cuts(kept: readonly Stock[], whole: number, bounds: Bounds): Map<string, number> {
  const most = (whole * bounds.max_share) / 100;
  const priced = kept.filter(s => s.value && s.price);
  const cut = new Map<string, number>();
  const taken = (s: Stock) => cut.get(s.symbol) ?? 0;
  for (const s of priced) if (worth(s) > most) cut.set(s.symbol, worth(s) - most);
  for (const sector of new Set(priced.map(sectorOf).filter(Boolean))) {
    const inside = priced.filter(s => sectorOf(s) === sector).sort((a, b) => byRank(b, a));
    let over = sum(inside.map(s => worth(s) - taken(s))) - (whole * bounds.max_sector) / 100;
    // the least wanted first, down to the share that Claude gives it; only when that is not enough, below it
    for (const floor of [true, false])
      for (const s of inside) {
        const keep = floor ? (whole * (s.case?.share ?? 0)) / 100 : 0;
        const more = Math.min(over, worth(s) - taken(s) - keep);
        if (more > 0) {
          cut.set(s.symbol, taken(s) + more);
          over -= more;
        }
      }
  }
  return new Map([...cut].filter(([, x]) => x >= SMALL * whole));
}

/** The most wanted first: by the share that Claude gives it, then by score. */
const byRank = (a: Stock, b: Stock) =>
  (b.case?.share ?? 0) - (a.case?.share ?? 0) ||
  (b.case?.score ?? 0) - (a.case?.score ?? 0) ||
  (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0);

/**
 * Up to the share that each deserves, with the cash over what is to be kept, sales included. And why a new one gets nothing.
 * `ask`: what would be bought after another check, and why it needs one. It takes no cash and no room from the others.
 */
function buys(
  kept: readonly Stock[],
  wanted: readonly Stock[],
  sold: Trades,
  cash: number,
  whole: number,
  bounds: Bounds,
  today: Day
): { bought: Map<string, Trade>; refused: Map<string, string>; ask: Map<string, string> } {
  let left = cash - sum([...sold.values()].map(t => t.amount)) - (whole * bounds.min_cash) / 100;
  let places = bounds.stocks - kept.length;
  const has = (s: Stock) => worth(s) + (sold.get(s.symbol)?.amount ?? 0);
  const inSector = new Map<string, number>();
  const add = (sector: string, x: number) => inSector.set(sector, (inSector.get(sector) ?? 0) + x);
  for (const s of kept) add(sectorOf(s), has(s));
  const more = kept.filter(
    s =>
      !sold.has(s.symbol) &&
      !doubts(s, today).length &&
      s.case?.share &&
      (s.case.buy_at === null || (s.price ?? 0) <= s.case.buy_at)
  );
  const bought = new Map<string, Trade>();
  const refused = new Map<string, string>();
  const ask = new Map<string, string>();
  const stale = (s: Stock) => isStale(s.case!, today);
  const inTurn = (a: Stock, b: Stock) => Number(stale(a)) - Number(stale(b)) || byRank(a, b);
  for (const s of [...more, ...wanted].sort(inTurn)) {
    const isNew = !held(s);
    if (isNew && places <= 0) {
      refused.set(s.symbol, 'The basket has all its stocks');
      continue;
    }
    const sector = sectorOf(s);
    const price = s.price!;
    const deserves = (whole * Math.min(s.case!.share!, bounds.max_share)) / 100;
    const want = deserves - (isNew ? 0 : has(s));
    const room = sector
      ? (whole * bounds.max_sector) / 100 - (inSector.get(sector) ?? 0)
      : Infinity;
    const exact = Math.min(want, room, left) / price + TINY;
    const quantity = bounds.part_shares ? Math.floor(exact * 1e4) / 1e4 : Math.floor(exact);
    const amount = quantity * price;
    // at the price of the check there was nothing to buy: only the fall since then asks for more
    const then = s.checked_price;
    const fell =
      !isNew && then !== null && price < then && deserves - s.quantity * then < SMALL * whole;
    if (quantity > 0 && amount >= SMALL * whole && (stale(s) || fell)) {
      const day = spoken(s.case!.day);
      ask.set(
        s.symbol,
        stale(s)
          ? `Its last check, on ${day}, is too old to buy on. Ask Claude again first`
          : `It is under its share only because its price fell since the check on ${day}. Ask Claude again before buying more`
      );
    } else if (quantity > 0 && amount >= SMALL * whole) {
      bought.set(s.symbol, { quantity, amount });
      left -= amount;
      add(sector, amount);
      if (isNew) places--;
    } else if (isNew && room < Math.min(want, left))
      refused.set(s.symbol, `${sector} has the most that one sector may have`);
    else if (isNew && left < want) refused.set(s.symbol, 'Too little cash for it now');
    else if (isNew) refused.set(s.symbol, 'Its share of the basket buys no whole share');
  }
  return { bought, refused, ask };
}

const line = (s: Stock, verdict: Verdict, reason: string, causes: Why[]): Line => ({
  symbol: s.symbol,
  name: s.name,
  sector: sectorOf(s),
  held: held(s),
  verdict,
  reason,
  price: s.price,
  growth: null,
  days: null,
  share_now: null,
  share_after: null,
  quantity: null,
  amount: null,
  to_sell_price: null,
  at_risk: null,
  causes: causes.filter(([cause]) => cause),
  price_known: priceNow(s) !== null,
});

function ofHeld(
  s: Stock,
  cut: ReadonlyMap<string, number>,
  trades: Trades,
  ask: ReadonlyMap<string, string>,
  bounds: Bounds,
  whole: number,
  today: Day,
  makesWay: boolean
): Line {
  const c = s.case;
  const now = priceNow(s);
  const why = doubts(s, today).filter(([cause]) => cause !== 'no_place' || makesWay);
  const texts = (some: readonly Why[]) => sentences(some.map(([, text]) => text));
  let out: Line;
  if (broken(s)) {
    const reason = c?.summary ?? '';
    out = line(s, 'sell', reason, [['sell', reason]]);
  } else if (cut.has(s.symbol)) {
    const sells = trades.has(s.symbol);
    const over =
      worth(s) > (whole * bounds.max_share) / 100
        ? `Over the most in one stock, ${plain(bounds.max_share)}%`
        : `${sectorOf(s)} is over the most in one sector, ${plain(bounds.max_sector)}%`;
    const all: Why[] = [
      ['trim', sells ? over : `${over}, and one share is all there is to sell`],
      ...why,
    ];
    out = line(s, sells ? 'trim' : 'look', texts(all), all);
  } else if (
    c &&
    why.every(([cause]) => isKnown(cause, c, today)) &&
    (why.length || c.share === 0)
  ) {
    const reason = sentences([
      "Keep for now, don't add more",
      ...(why.length ? [`Open doubt: ${c.summary}`] : []),
      ...(c.share === 0 ? [`Others deserve new money more: ${c.share_why}`] : []),
      ...(c.review ? [`Look again on ${spoken(c.review)}`] : []),
    ]);
    out = line(s, 'hold', reason, why); // still a cause, or the doubt would be told again
  } else if (why.length) {
    out = line(s, 'look', texts(why), why);
  } else if (ask.has(s.symbol)) {
    out = line(s, 'look', ask.get(s.symbol)!, []);
  } else if (trades.has(s.symbol)) {
    const reason = c?.share_why || 'It has less than the share it deserves';
    out = line(s, 'more', reason, [['more', reason]]);
  } else {
    out = line(s, 'hold', c?.summary ?? '', []);
  }
  out.growth = s.growth;
  out.days = s.since === null ? null : daysBetween(s.since, today);
  if (c && c.sell_below !== null && now) {
    out.to_sell_price = (c.sell_below / now - 1) * 100;
    if (now > c.sell_below) out.at_risk = s.quantity * (now - c.sell_below);
  }
  return out;
}

function ofFollowed(s: Stock, whyNot: ReadonlyMap<string, Instead>): Line {
  const no = whyNot.get(s.symbol);
  const { verdict, cause, reason } = no ?? {
    verdict: 'buy' as const,
    cause: 'buy',
    reason: s.case?.share_why || s.case?.summary || '',
  };
  return line(s, verdict, reason, [[cause, reason]]);
}

/** In % a year, of these shares (1 is all) over the last year: cash doesn't move. Null when it is unknown for one of them. */
export function basketVolatility(shares: ReadonlyMap<string, number>, moves: Moves): number | null {
  const of = [...shares].filter(([, x]) => x > 0);
  if (!of.length) return 0;
  const known = of.flatMap(([s, x]) => {
    const mine = moves.get(s);
    return mine ? [{ x, mine }] : [];
  });
  if (known.length < of.length) return null;
  const days = inOrder(known[0].mine.keys())
    .filter(d => known.every(({ mine }) => mine.has(d)))
    .slice(-YEAR);
  return volatility(days.map(d => sum(known.map(({ x, mine }) => x * mine.get(d)!))));
}
