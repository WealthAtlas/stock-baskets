/**
 * Scores stocks for one basket: from the figures and prices of all candidates to scores, a shortlist for Claude to check, and
 * picks. Amounts and what to do now are in plan.ts.
 *
 * Reject what can't be judged or sold again, score the rest on four things, each as important as the basket's strategy says,
 * and take the best that fit. The score is an ordering, not a forecast: it has not been tested on past data.
 */
import { inOrder, type Day } from './days';
import type { Prices } from './growth';

/** Days of trading. */
export const YEAR = 252;
const MONTH = 21;
/** Moves almost as one with something that is in the basket. */
const MAX_CORRELATION = 0.8;
/** A sector with fewer known values is compared with all candidates. */
const PEERS = 8;
/** In % a year, over the last 3 months. Under it a stock is asleep, or held still by a takeover. How much more it should move is for Claude, by the bio. */
const LEAST_MOVE = 13;
/** Fewer than this say nothing of how two stocks move together. */
const COMMON_DAYS = 120;

export type Score = 'value' | 'quality' | 'growth' | 'trend';
export type Measures = Record<string, number | null>;
/** symbol -> day -> the return of that day */
export type Moves = ReadonlyMap<string, Prices>;

/** What each score is made of: a measure, and whether more is better. */
const SCORES: Record<Score, Record<string, boolean>> = {
  value: { earnings_yield: true, book_yield: true, cash_yield: true, ebitda_yield: true },
  quality: { roe: true, operating_margin: true, debt_to_equity: false },
  growth: { sales_growth_quarter: true, profit_growth_quarter: true },
  trend: { return_12m: true, return_6m: true, above_200d: true },
};
const NAMES = Object.keys(SCORES) as Score[];
/** Compared with all candidates; the others with their own sector. */
const WITH_ALL: readonly Score[] = ['trend'];

/** What the source says of a stock. Null, or not there, is unknown. */
export type Figures = Record<string, number | string | null | undefined>;

export interface Candidate {
  symbol: string;
  figures: Figures;
  /** adjusted for splits and dividends: only for returns */
  closes: Prices;
  /** money traded on a usual day */
  turnover: number | null;
  /** with less than this in its market it is too hard to sell again */
  min_turnover: number;
}

/** One candidate, and what became of it. */
export interface Row {
  symbol: string;
  name: string;
  sector: string;
  price: number | null;
  measures: Measures;
  /** 0 to 100: better than this % of its peers */
  scores: Partial<Record<Score, number | null>>;
  score: number | null;
  held: boolean;
  /** in the basket, not bought yet */
  own: boolean;
  /** the searches that found it */
  angles: string[];
  /** why it can't be judged or bought, whatever the others are */
  problem: string;
  picked: boolean;
  why_not: string;
  /** the highest with anything in the basket or picked before it */
  correlation: number | null;
  correlated_with: string;
}

/** What the picks must fit. */
export interface Fits {
  /** what is held, by the screener's symbol: its sector, "" if unknown */
  held: ReadonlyMap<string, string>;
  /** how many the user wants to hold */
  stocks: number;
}

export const placesIn = (b: Fits) => Math.max(0, b.stocks - b.held.size);
const perSector = (b: Fits) => Math.max(1, Math.ceil(b.stocks / 3));

const number = (f: Figures, name: string) => {
  const x = f[name];
  return typeof x === 'number' ? x : null;
};
const words = (f: Figures, name: string) => {
  const x = f[name];
  return typeof x === 'string' ? x : '';
};

/** Adds without losing the small parts: the average of equal numbers is that number. */
function sum(xs: readonly number[]): number {
  let total = 0;
  let lost = 0;
  for (const x of xs) {
    const next = total + x;
    lost += Math.abs(total) >= Math.abs(x) ? total - next + x : x - next + total;
    total = next;
  }
  return total + lost;
}

const mean = (xs: readonly number[]) => sum(xs) / xs.length;

function deviation(xs: readonly number[]): number {
  const m = mean(xs);
  return Math.sqrt(sum(xs.map(x => (x - m) ** 2)) / (xs.length - 1));
}

function median(xs: readonly number[]): number {
  const all = [...xs].sort((a, b) => a - b);
  const half = all.length >> 1;
  return all.length % 2 ? all[half] : (all[half - 1] + all[half]) / 2;
}

export function returns(closes: Prices): Map<Day, number> {
  const days = inOrder(closes.keys());
  return new Map(days.slice(1).map((d, i) => [d, closes.get(d)! / closes.get(days[i])! - 1]));
}

/** Of daily returns in the last year, in % a year. */
export function volatility(moves: readonly number[]): number | null {
  const last = moves.slice(-YEAR);
  return last.length >= COMMON_DAYS ? deviation(last) * Math.sqrt(YEAR) * 100 : null;
}

export function measures(c: Candidate): Measures {
  const f = c.figures;
  const prices = inOrder(c.closes.keys()).map(d => c.closes.get(d)!);
  const moves = [...returns(c.closes).values()];
  const n = prices.length;
  const last = prices[n - 1];

  /** In %, between two moments, in days of trading before the last. */
  const change = (start: number, end: number) =>
    n > start ? (prices[n - 1 - end] / prices[n - 1 - start] - 1) * 100 : null;
  /** In %, over the average of so many days. */
  const above = (days: number) => (n >= days ? (last / mean(prices.slice(-days)) - 1) * 100 : null);
  /** A multiple as a yield in %, so that cheap is high. Below 0 is a loss, and the worst: 0. */
  const upsideDown = (name: string) => {
    const x = number(f, name);
    return x === null ? null : x > 0 ? 100 / x : 0;
  };

  const loss = number(f, 'pe') === null && (number(f, 'earnings_per_share') ?? 0) < 0;
  return {
    earnings_yield: loss ? 0 : upsideDown('pe'),
    book_yield: upsideDown('pb'),
    ebitda_yield: upsideDown('ev_to_ebitda'),
    cash_yield: number(f, 'cash_yield'),
    roe: number(f, 'roe'),
    operating_margin: number(f, 'operating_margin'),
    debt_to_equity: number(f, 'debt_to_equity'),
    sales_growth_quarter: number(f, 'sales_growth_quarter'),
    profit_growth_quarter: number(f, 'profit_growth_quarter'),
    sales_growth_expected: number(f, 'sales_growth_expected'),
    profit_estimate_change_90d: number(f, 'profit_estimate_change_90d'),
    // the last month is left out: what rose most in it often falls back
    return_12m: change(YEAR, MONTH),
    return_6m: change(YEAR / 2, MONTH),
    above_200d: above(200),
    above_50d: above(50),
    change_1m: change(MONTH, 0),
    change_3m: change(3 * MONTH, 0),
    change_6m: change(YEAR / 2, 0),
    change_12m: change(YEAR, 0),
    under_52w_high: n >= YEAR ? (last / Math.max(...prices.slice(-YEAR)) - 1) * 100 : null,
    volatility: volatility(moves),
    usual_daily_move: moves.length >= 3 * MONTH ? deviation(moves.slice(-3 * MONTH)) * 100 : null,
    turnover: c.turnover,
  };
}

/** Where the price has been, in the stock's own currency: what Claude sets its prices by. */
export function priceLevels(c: Candidate): Record<string, number> {
  const price = number(c.figures, 'price');
  const closes = inOrder(c.closes.keys()).map(d => c.closes.get(d)!);
  if (price === null || !closes.length) return {};
  const scale = price / closes[closes.length - 1]; // the closes are without dividends, and London's in pence
  const out: Record<string, number> = {};
  for (const [name, days] of Object.entries({ '50d': 50, '200d': 200 }))
    if (closes.length >= days) out[`average_${name}`] = mean(closes.slice(-days)) * scale;
  for (const [name, days] of Object.entries({ '3m': 3 * MONTH, '52w': YEAR }))
    if (closes.length >= days) {
      out[`low_${name}`] = Math.min(...closes.slice(-days)) * scale;
      out[`high_${name}`] = Math.max(...closes.slice(-days)) * scale;
    }
  return out;
}

/** The median of each figure in each sector, where enough are known: is a P/E of 18 dear here? */
export function usual(
  candidates: readonly Candidate[],
  figures: readonly string[]
): Record<string, Record<string, number>> {
  const sectors = new Set(candidates.map(c => words(c.figures, 'sector')).filter(Boolean));
  const out: Record<string, Record<string, number>> = {};
  for (const sector of sectors) {
    const same = candidates.filter(c => c.figures.sector === sector);
    const known = figures.map(
      f => [f, same.map(c => number(c.figures, f)).filter(x => x !== null)] as const
    );
    if (known.some(([, xs]) => xs.length))
      out[sector] = Object.fromEntries(
        known.filter(([, xs]) => xs.length >= PEERS).map(([f, xs]) => [f, median(xs)])
      );
  }
  return out;
}

/** The multiples, which `measures` keeps upside down. */
const MULTIPLES = { pe: 'earnings_yield', pb: 'book_yield', ev_to_ebitda: 'ebitda_yield' };

/**
 * The median of each measure among the companies of one sector, where enough are known. A multiple is of those that have
 * one: a loss has no P/E.
 */
export function sectorMedians(among: readonly Measures[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of new Set(among.flatMap(m => Object.keys(m)))) {
    const known = among.map(m => m[name] ?? null).filter(x => x !== null);
    if (known.length >= PEERS) out[name] = median(known);
  }
  for (const [name, upsideDown] of Object.entries(MULTIPLES)) {
    const known = among.flatMap(m => (m[upsideDown] ? [100 / m[upsideDown]] : []));
    if (known.length >= PEERS) out[name] = median(known);
  }
  return out;
}

/** 0 is the lowest and 100 the highest of `among`, which has `x` in it. Equal ones share the middle. */
export function percentile(x: number, among: readonly number[]): number {
  if (among.length < 2) return 50;
  const below = among.filter(y => y < x).length;
  const equal = among.filter(y => y === x).length;
  return (100 * (below + (equal - 1) / 2)) / (among.length - 1);
}

/** A score is known when at least half of its measures are; a trend by its 6 months, or a new listing would never be found. */
function canScore(m: Measures, name: Score): boolean {
  if (name === 'trend' && (m.return_6m ?? null) !== null) return true;
  const parts = Object.keys(SCORES[name]);
  return parts.filter(k => (m[k] ?? null) !== null).length * 2 >= parts.length;
}

/** The whole one is known when all that count are. */
function giveScores(rows: readonly Row[], weights: Partial<Record<Score, number>>): void {
  for (const name of NAMES) {
    const parts = Object.entries(SCORES[name]);
    const got = new Map<Row, number[]>(rows.map(r => [r, []]));
    for (const [measure, moreIsBetter] of parts) {
      const everyone: number[] = [];
      const sectors = new Map<string, number[]>();
      for (const r of rows) {
        const x = r.measures[measure];
        if (x === null) continue;
        everyone.push(x);
        sectors.set(r.sector, [...(sectors.get(r.sector) ?? []), x]);
      }
      for (const r of rows) {
        const x = r.measures[measure];
        if (x === null) continue;
        const same = sectors.get(r.sector)!;
        const all = WITH_ALL.includes(name) || same.length < PEERS || !r.sector;
        const p = percentile(x, all ? everyone : same);
        got.get(r)!.push(moreIsBetter ? p : 100 - p);
      }
    }
    for (const [r, mine] of got) r.scores[name] = canScore(r.measures, name) ? mean(mine) : null;
  }
  const count = NAMES.map(name => [name, weights[name] ?? 0] as const).filter(([, w]) => w > 0);
  const whole = sum(count.map(([, w]) => w));
  for (const r of rows) {
    const known = count.flatMap(([name, w]) => {
      const x = r.scores[name] ?? null;
      return x === null ? [] : [x * w];
    });
    r.score = count.length && known.length === count.length ? sum(known) / whole : null;
  }
}

/** Why a stock can't be judged or sold again, or "". How much it may move is Claude's to judge. */
function unfit(c: Candidate, m: Measures): string {
  if (number(c.figures, 'price') === null) return 'No price';
  if (m.return_6m === null || m.volatility === null) return 'Less than half a year of prices';
  if (m.turnover === null || m.turnover < c.min_turnover) return 'Too little traded';
  return '';
}

/**
 * Why a new stock has no chance worth checking to rise within months, or "". All three signs must be known and point down: a fallen
 * stock with growing sales or rising estimates stays, and so does one without analysts. Expected sales are no sign: analysts nearly always expect more. `ahead`: there is a
 * reason that figures don't show yet, so that they all point down is no surprise.
 */
export function stuck(m: Measures, ahead: boolean): string {
  if (m.usual_daily_move !== null && m.usual_daily_move * Math.sqrt(YEAR) < LEAST_MOVE)
    return 'Hardly moves: nothing to gain within months';
  const { change_6m, above_50d } = m;
  const signs = [
    // under where it was, but over its recent average: it may be turning
    change_6m === null || above_50d === null ? null : Math.max(change_6m, above_50d),
    m.sales_growth_quarter,
    m.profit_estimate_change_90d,
  ];
  return !ahead && signs.every(x => x !== null && x < 0)
    ? 'Price, sales and profit estimates all point down'
    : '';
}

/** Companies that had a figure: of fewer nothing can be said. */
const FEW = 5;
/** The figures that a pick depends on, as the pages call them. */
const TOLD: Record<string, string> = {
  earnings_yield: 'P/E',
  book_yield: 'price to book',
  ebitda_yield: 'EV to EBITDA',
  cash_yield: 'cash yield',
  roe: 'return on equity',
  operating_margin: 'operating margin',
  debt_to_equity: 'debt to equity',
  sales_growth_quarter: 'sales growth',
  profit_growth_quarter: 'profit growth',
  sales_growth_expected: 'expected sales growth',
  profit_estimate_change_90d: 'changes of profit estimates',
  return_12m: '12 months of prices',
  return_6m: '6 months of prices',
  above_200d: '200 days of prices',
  turnover: 'money traded',
};

/**
 * What a source stopped giving: figures that at least half of the companies that had them in `before` lack in `now`. Only the same
 * companies are compared, because another search finds others, and a bank never had an EV to EBITDA. `needed`: what no pick can
 * do without, because every stock is unfit or without a score then.
 */
export function lost(
  before: readonly Row[],
  now: readonly Row[],
  weights: Partial<Record<Score, number>>
): { figures: string[]; needed: string[] } {
  const later = new Map(now.map(r => [r.symbol, r]));
  const both = before.flatMap(r => {
    const x = later.get(r.symbol);
    return x ? [[r, x] as const] : [];
  });
  const isLost = (has: (r: Row) => boolean) => {
    const had = both.filter(([r]) => has(r));
    return had.length >= FEW && had.filter(([, r]) => has(r)).length * 2 <= had.length;
  };
  const noPrice = isLost(r => r.price !== null);
  const gone = Object.keys(TOLD).filter(k => isLost(r => (r.measures[k] ?? null) !== null));
  const scores = NAMES.filter(name => weights[name] && isLost(r => canScore(r.measures, name)));
  return {
    figures: [
      ...(noPrice ? ['price'] : []),
      ...(isLost(r => !!r.sector) ? ['sector'] : []),
      ...gone.map(k => TOLD[k]),
    ],
    needed: [
      ...(noPrice ? ['price'] : []),
      ...(gone.includes('turnover') ? ['money traded'] : []),
      ...scores.map(name => `${name} score`),
    ],
  };
}

/** Of the daily returns in the last year. Null when they have too few days in common. */
export function correlation(a: Prices, b: Prices): number | null {
  const days = inOrder([...a.keys()].filter(d => b.has(d))).slice(-YEAR);
  if (days.length < COMMON_DAYS) return null;
  const x = days.map(d => a.get(d)!);
  const y = days.map(d => b.get(d)!);
  const mx = mean(x);
  const my = mean(y);
  const spread = Math.sqrt(sum(x.map(i => (i - mx) ** 2)) * sum(y.map(j => (j - my) ** 2)));
  return spread ? sum(x.map((i, k) => (i - mx) * (y[k] - my))) / spread : null;
}

/**
 * Every candidate, the best first and those without a score last. `own`: in the basket, not bought yet. `weights`: how much
 * each score counts; without them all count the same. `peers`: only compared with, and not in the answer.
 */
export function score(
  candidates: readonly Candidate[],
  held: ReadonlySet<string>,
  own: ReadonlySet<string>,
  weights: Partial<Record<Score, number>> = { value: 1, quality: 1, growth: 1, trend: 1 },
  peers: readonly Row[] = []
): Row[] {
  const rows = candidates.map((c): Row => {
    const m = measures(c);
    return {
      symbol: c.symbol,
      name: words(c.figures, 'name'),
      sector: words(c.figures, 'sector'),
      price: number(c.figures, 'price'),
      measures: m,
      scores: {},
      score: null,
      held: held.has(c.symbol),
      own: own.has(c.symbol),
      angles: [],
      problem: unfit(c, m),
      picked: false,
      why_not: '',
      correlation: null,
      correlated_with: '',
    };
  });
  // what can't be bought would only distort the comparison; the basket's own stocks are compared, whatever is wrong with them
  const scored = rows.filter(r => r.held || r.own || !r.problem);
  giveScores([...scored, ...peers], weights);
  for (const r of scored)
    if (r.score === null && !r.problem) {
      const missing = NAMES.filter(name => weights[name] && (r.scores[name] ?? null) === null);
      r.problem = `Too few figures for ${missing.join(', ')}`;
    }
  for (const r of rows) r.why_not = r.held ? 'Held' : r.problem;
  return rows.sort(
    (a, b) =>
      Number(a.score === null) - Number(b.score === null) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      (a.symbol < b.symbol ? -1 : 1)
  );
}

/**
 * What can lift a price within months, each with the score that must count for it: sales that grow fast, profit estimates that are
 * raised, a price that rises more than most. Over 0 is good.
 */
const RISING: [Score, (r: Row) => number][] = [
  ['growth', r => r.measures.sales_growth_quarter ?? 0],
  ['growth', r => r.measures.profit_estimate_change_90d ?? 0],
  ['trend', r => (r.scores.trend ?? 0) - 50],
];

/**
 * New stocks that could be bought: the best of each angle, then the second best of each, and so on. What is RISING most takes
 * turns too, whatever its score: a company that grows fast at a loss is poor value and quality, and would never come first.
 */
export function inTurns(rows: readonly Row[], weights: Partial<Record<Score, number>>): Row[] {
  const fit = rows.filter(r => !r.why_not && !r.own);
  const angles = new Set(fit.flatMap(r => r.angles));
  const lists = [...angles].map(a => fit.filter(r => r.angles.includes(a)));
  for (const [name, of] of RISING)
    if (weights[name]) lists.push(fit.filter(r => of(r) > 0).sort((a, b) => of(b) - of(a)));
  const out = new Set<Row>();
  for (let i = 0; lists.some(some => i < some.length); i++)
    for (const some of lists) if (i < some.length) out.add(some[i]);
  return [...out];
}

/** The new stocks that Claude checks: more than there are places, because it may take some out. */
export function shortlist(
  rows: readonly Row[],
  basket: Fits,
  moves: Moves,
  size: number,
  against: ReadonlyMap<string, string>,
  weights: Partial<Record<Score, number>>
): Row[] {
  const most = perSector(basket);
  const sectors = [...basket.held.values()];
  const fit: Row[] = [];
  for (const r of inTurns(rows, weights)) {
    const no = against.get(r.symbol);
    if (no !== undefined) r.why_not = no;
    else if (r.sector && sectors.filter(s => s === r.sector).length >= most)
      r.why_not = `Already ${most} in ${r.sector}`;
    else fit.push(r);
  }
  const spare = Math.max(0, size - placesIn(basket));
  const chosen = take(
    fit,
    basket,
    moves,
    size,
    Math.max(1, Math.ceil((basket.stocks + spare) / 3))
  );
  for (const r of fit)
    if (!r.why_not && !chosen.includes(r)) r.why_not = 'Not on the shortlist: others came first';
  return chosen;
}

/** The first of `rows` for the free places. How much one sector may have is a limit of the plan. */
export function pick(
  rows: readonly Row[],
  basket: Fits,
  moves: Moves,
  against: ReadonlyMap<string, string>
): Row[] {
  for (const r of rows) {
    r.picked = false;
    r.why_not = r.problem || (against.get(r.symbol) ?? '');
  }
  const fit = rows.filter(r => !r.why_not);
  const places = placesIn(basket);
  const chosen = take(fit, basket, moves, places, basket.stocks + basket.held.size);
  for (const r of fit) {
    r.picked = chosen.includes(r);
    if (!r.picked && !r.why_not)
      r.why_not = places ? 'Others came first' : 'The basket has all its stocks';
  }
  return chosen;
}

/** Down the list, leaving out what would make the basket one-sided, and saying so. */
function take(
  fit: readonly Row[],
  basket: Fits,
  moves: Moves,
  most: number,
  inOneSector: number
): Row[] {
  const near = new Map(
    [...basket.held.keys()].flatMap(s => {
      const x = moves.get(s);
      return x ? [[s, x] as const] : [];
    })
  );
  const sectors = [...basket.held.values()];
  const out: Row[] = [];
  for (const r of fit) {
    if (out.length >= most) break;
    const mine = moves.get(r.symbol);
    if (!mine) throw new Error(`No returns of ${r.symbol}`);
    r.correlation = null;
    r.correlated_with = '';
    for (const [s, other] of near) {
      const x = correlation(mine, other);
      if (x === null) continue;
      const first = r.correlation === null || x > r.correlation;
      if (first || (x === r.correlation && s > r.correlated_with)) {
        r.correlation = x;
        r.correlated_with = s;
      }
    }
    if (r.sector && sectors.filter(s => s === r.sector).length >= inOneSector)
      r.why_not = `Already ${inOneSector} in ${r.sector}`;
    else if (r.correlation !== null && r.correlation > MAX_CORRELATION)
      r.why_not = `Moves with ${r.correlated_with}`;
    else {
      out.push(r);
      near.set(r.symbol, mine);
      sectors.push(r.sector);
    }
  }
  return out;
}
