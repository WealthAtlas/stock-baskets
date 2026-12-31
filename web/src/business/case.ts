/**
 * The case for one stock: what Claude found, how much of the basket it deserves, and the prices and the day at which to act or
 * look again. Claude or the user sets them; code checks that they make sense, keeps them right after a split, and says when
 * one is reached. No network, no Claude.
 */
import { Refused } from './changes';
import { isDay, type Day } from './days';
import { plain } from './text';

const PRICES = ['buy_at', 'sell_below', 'sell_above'] as const;
export type Levels = Record<(typeof PRICES)[number], number | null>;

/** The first three are of a stock to buy, the others of one that is held. "" is not checked. */
export type Checked = 'fits' | 'wait' | 'skip' | 'stands' | 'unclear' | 'broken' | '';

/** As it is saved. Prices are in the basket's currency. Null: there is none, or it is unknown. */
export interface Case extends Levels {
  /** of the check, or of the user's change */
  day: Day;
  verdict: Checked;
  summary: string;
  /** of a stock to buy: is it dear, hyped, fair or cheap, and why */
  price_view: string;
  news: string[];
  for_it: string[];
  against_it: string[];
  sources: string[];
  /** why there is no answer */
  error: string;
  /** % of the basket it should get; 0 is no place */
  share: number | null;
  share_why: string;
  review: Day | null;
  /** when the company reports next, as the source expected on the day of the check */
  results: Day | null;
  wrong_if: string;
  levels_why: string;
  /** who set the prices, the day and the share */
  by: 'you' | 'Claude';
  /** what Claude set and code refused */
  left_out: string[];
  /** the sell price before, when it went down */
  lowered_from: number | null;
  sector: string;
  score: number | null;
  /** what it is made of */
  scores: Record<string, number | null>;
  /** of the stock's own market, and what one unit of it was worth in the basket's */
  currency: string;
  rate: number;
  /** the day on which the daily news raised the doubt in it */
  heard: Day | null;
  /** a scan put the stock into the basket, not the user */
  found: boolean;
}

export const newCase = (day: Day, more: Partial<Case> = {}): Case => ({
  day,
  verdict: '',
  summary: '',
  price_view: '',
  news: [],
  for_it: [],
  against_it: [],
  sources: [],
  error: '',
  share: null,
  share_why: '',
  buy_at: null, // buy at this price or lower; null: at today's
  sell_below: null,
  sell_above: null,
  review: null,
  results: null,
  wrong_if: '',
  levels_why: '',
  by: 'Claude',
  left_out: [],
  lowered_from: null,
  sector: '',
  score: null,
  scores: {},
  currency: '',
  rate: 1,
  heard: null,
  found: false,
  ...more,
});

/** One saved by an earlier version: what it lacks is empty, and what is not known any more goes. */
export function readCase(saved: { day: Day } & Record<string, unknown>): Case {
  const known = Object.keys(newCase(saved.day));
  return newCase(
    saved.day,
    Object.fromEntries(Object.entries(saved).filter(([k]) => known.includes(k)))
  );
}

/** With each price in the currency of the stock's own market too, where the broker shows it. */
export const shown = (c: Case): Case & { own: Levels } => {
  const own = (x: number | null) => (x === null ? null : x / c.rate);
  return {
    ...c,
    own: {
      buy_at: own(c.buy_at),
      sell_below: own(c.sell_below),
      sell_above: own(c.sell_above),
    },
  };
};

export const proven = (c: Case) => c.sources.some(x => /^https?:\/\//.test(x));

/** `ratio`: what one share became since the case was made. */
export function afterSplits(c: Case, ratio: number): Case {
  const now = (x: number | null) => (x === null ? null : x / ratio);
  return {
    ...c,
    buy_at: now(c.buy_at),
    sell_below: now(c.sell_below),
    sell_above: now(c.sell_above),
    lowered_from: now(c.lowered_from),
  };
}

/**
 * The prices and the day that Claude set, without those that can't be right, and why each was left out.
 * Prices here are all in one currency. A sell price must be under the price at which it is bought, a target over it.
 */
export function checked(
  said: Partial<Levels> & { review?: unknown },
  price: number | null,
  today: Day
): { good: Levels & { review: Day | null }; wrong: string[] } {
  const good = {
    buy_at: said.buy_at ?? null,
    sell_below: said.sell_below ?? null,
    sell_above: said.sell_above ?? null,
    review: null as Day | null,
  };
  const wrong: string[] = [];
  const names = { buy_at: 'buy', sell_below: 'sell', sell_above: 'target' };
  for (const k of PRICES)
    if (good[k] !== null && good[k] <= 0) {
      good[k] = null;
      wrong.push(`the ${names[k]} price was not over 0`);
    }
  if (price === null) {
    for (const k of PRICES) good[k] = null;
  } else {
    // to buy at more than today's price is to buy today
    if (good.buy_at !== null && good.buy_at >= price) good.buy_at = null;
    const start = good.buy_at ?? price;
    if (good.sell_below !== null && good.sell_below >= start) {
      wrong.push(`the sell price ${plain(good.sell_below)} was not under ${plain(start)}`);
      good.sell_below = null;
    }
    if (good.sell_above !== null && good.sell_above <= start) {
      wrong.push(`the target ${plain(good.sell_above)} was not over ${plain(start)}`);
      good.sell_above = null;
    }
  }
  const review = String(said.review);
  if (!isDay(review)) wrong.push('the review date could not be read');
  else if (review <= today) wrong.push(`the review date ${review} was not in the future`);
  else good.review = review;
  if (price === null) wrong.push('the price is unknown, so no price could be checked');
  return { good, wrong };
}

/** What stays of the case before. The user's own prices are never replaced by Claude's; a review day that has come is. */
export function follow(now: Case, old: Case | null): Case {
  if (!old) return now;
  const sameDoubt = now.verdict === 'unclear' && old.verdict === 'unclear';
  const x: Case = { ...now, found: old.found, heard: sameDoubt ? old.heard : null };
  // a check of one stock sets no share
  if (x.share === null) Object.assign(x, { share: old.share, share_why: old.share_why });
  // nothing was learnt: what was known stays, with the day it is from
  if (x.error) return { ...old, error: x.error, share: x.share, share_why: x.share_why };
  if (old.by === 'you') {
    const { buy_at, sell_below, sell_above, wrong_if, levels_why, share, share_why, by } = old;
    const kept = { buy_at, sell_below, sell_above, wrong_if, levels_why, share, share_why, by };
    const due = old.review !== null && old.review <= x.day;
    return { ...x, ...kept, review: due ? x.review : old.review, left_out: [] };
  }
  if (old.sell_below && x.sell_below && x.sell_below < old.sell_below * 0.999)
    x.lowered_from = old.sell_below;
  return x;
}

/** The case after news that matters: another verdict and why. The prices, the day and the share stay. */
export const hear = (
  old: Case | null,
  said: Pick<Case, 'verdict' | 'summary' | 'news' | 'sources'>,
  today: Day
): Case => ({
  ...(old ?? newCase(today)),
  day: today,
  verdict: said.verdict,
  summary: said.summary,
  news: said.news,
  sources: said.sources,
  price_view: '',
  for_it: [],
  against_it: [],
  error: '',
  heard: said.verdict === 'unclear' ? today : null,
});

/** The user's own prices, day and share, beside what Claude found. Claude's checks leave them alone from now on. */
export function setByUser(
  old: Case | null,
  today: Day,
  own: Levels & { review: Day | null; wrong_if: string; share: number | null }
): Case {
  const { buy_at, sell_below, sell_above, review, share } = own;
  if ([buy_at, sell_below, sell_above].some(x => x !== null && !(x > 0)))
    throw new Refused('A price has to be over 0');
  if (sell_below !== null && [buy_at, sell_above].some(x => x !== null && sell_below >= x))
    throw new Refused(
      'The price to sell under has to be lower than the price to buy at and the target'
    );
  if (review !== null && review <= today)
    throw new Refused('The review day has to be in the future');
  if (share !== null && !(0 <= share && share <= 100))
    throw new Refused('The share is in % of the basket, 0 to 100');
  return {
    ...(old ?? newCase(today)),
    buy_at,
    sell_below,
    sell_above,
    review,
    wrong_if: own.wrong_if.trim(),
    share,
    share_why: 'Your choice',
    levels_why: '',
    by: 'you',
    left_out: [],
    lowered_from: null,
  };
}

/** Why the user should act on or look at a stock: a cause that stays the same while it lasts, "" when nothing happened, and the text. */
export type Why = readonly [cause: string, text: string];

/** Why a held stock needs a look: a price or the day has come. Without a price only the day can. */
export function reached(c: Case, price: number | null, today: Day): Why[] {
  const out: Why[] = [];
  if (price !== null && c.sell_below !== null && price <= c.sell_below)
    out.push(['sell_below', 'It is under its sell price']);
  if (price !== null && c.sell_above !== null && price >= c.sell_above)
    out.push(['target', 'It reached its target']);
  if (c.review !== null && c.review <= today) out.push(['review', 'Its review day has come']);
  return out;
}
