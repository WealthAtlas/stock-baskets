/** All that one scan or check read, what Claude said of it, and what becomes of each stock. Everything goes by `marketSymbol`. */
import type * as comparison from '../advisor/comparison';
import type * as holding from '../advisor/holding';
import type * as opinion from '../advisor/opinion';
import { COUNTS, words, type Strategy } from '../advisor/strategy';
import { checked, follow, newCase, reached, type Case, type Levels } from '../business/case';
import { isDay, type Day } from '../business/days';
import * as overview from '../business/overview';
import { priceLevels, returns, score, usual, type Row } from '../business/ranking';
import { note } from './logs';
import { MARKETS, marketSymbol, place, todayIn, type Market as Exchange } from './markets';
import { heldSince } from '../business/today';
import * as store from './store';
import type { Company } from './sources';

/** What Claude hears of a stock beside its scores. */
export const FIGURES = [
  'pe',
  'forward_pe',
  'pb',
  'ev_to_ebitda',
  'cash_yield',
  'dividend_yield',
  'roe',
  'operating_margin',
  'net_margin',
  'debt_to_equity',
  'sales_growth_quarter',
  'profit_growth_quarter',
  'sales_growth_expected',
  'profit_estimate_change_90d',
  'market_cap',
  'results_expected',
];
/** With the median of the sector. */
const COMPARED = ['pe', 'pb', 'ev_to_ebitda', 'roe', 'operating_margin'];
const PATH = [
  'return_12m',
  'return_6m',
  'change_3m',
  'change_1m',
  'above_200d',
  'above_50d',
  'under_52w_high',
  'volatility',
  'usual_daily_move',
];
const PRICES = ['buy_at', 'sell_below', 'sell_above'] as const;

/** 4 digits: more would say more than is known. */
const short = <T>(x: T) =>
  typeof x === 'number' && !Number.isInteger(x) ? Number(x.toPrecision(4)) : (x ?? null);
const shorten = (x: object) =>
  Object.fromEntries(Object.entries(x).map(([k, v]) => [k, short(v as unknown)]));
const each = <T>(names: readonly string[], of: (name: string) => T) =>
  Object.fromEntries(names.map(k => [k, of(k)]));

/** What one unit of a currency is worth in the basket's. */
export type Rates = Record<string, number>;
type Said = opinion.Answer | holding.Answer;

export class Market {
  /** of the check of each stock */
  readonly answers = new Map<string, Said>();
  /** why there is no answer on a stock */
  readonly errors = new Map<string, string>();
  /** not what the bio asks for, and why */
  readonly foreign = new Map<string, string>();
  /** of the basket, that Claude gives each */
  shares = new Map<string, comparison.Answer['shares'][number]>();
  readonly found: ReadonlyMap<string, Company>;
  readonly by: ReadonlyMap<string, Row>;
  readonly moves: ReadonlyMap<string, ReadonlyMap<Day, number>>;
  readonly how: string;
  private readonly usual: ReturnType<typeof usual>;

  constructor(
    readonly basket: store.Basket,
    readonly strategy: Strategy,
    /** the basket's own stocks: their symbol in it */
    readonly own: Map<string, string>,
    readonly names: ReadonlyMap<string, string>,
    readonly held: ReadonlySet<string>,
    /** of the buys of what is held */
    private readonly notes: ReadonlyMap<string, string[]>,
    /** the first buy of what is held */
    readonly since: ReadonlyMap<string, Day>,
    /** as they were before */
    public cases: ReadonlyMap<string, Case>,
    readonly rates: Rates,
    found: readonly Company[],
    /** the best score first */
    readonly rows: Row[],
    readonly today: Day
  ) {
    this.found = new Map(found.map(x => [x.symbol, x]));
    this.by = new Map(rows.map(r => [r.symbol, r]));
    this.moves = new Map(
      found.filter(c => c.closes.size).map(c => [c.symbol, returns(c.closes)] as const)
    );
    this.usual = usual(found, COMPARED);
    const indexes = basket.indexes.map(x => x.name).join(', ');
    this.how = `${words(strategy)} Compared with: ${indexes || 'no index, so with cash'}.`;
  }

  readonly sector = (s: string) => this.by.get(s)?.sector ?? '';

  /** Where it trades. */
  exchange(s: string): Exchange {
    const own = this.own.get(s);
    return own === undefined
      ? MARKETS[this.found.get(s)!.figures.currency]
      : place(MARKETS[this.basket.currency], own).market;
  }

  rate = (s: string) => this.rates[this.exchange(s).code];
  notesOf = (s: string) => this.notes.get(s) ?? [];

  /** The user may have set prices since they were read: theirs are never replaced. */
  async readCasesAgain(): Promise<void> {
    this.cases = byMarketSymbol(this.own, await store.cases(this.basket.id));
  }

  /** What may not be picked, and why. */
  against(): Map<string, string> {
    const out = new Map<string, string>();
    for (const [s, x] of this.shares)
      if (x.share <= 0) out.set(s, `Claude gives it no place: ${x.why}`);
    for (const [s, o] of this.answers) if (o.verdict === 'skip') out.set(s, `Claude: ${o.summary}`);
    for (const [s, why] of this.foreign) out.set(s, `Not for this basket: ${why}`);
    return out;
  }

  /** What Claude hears of a stock from code. Never a quantity, cost, growth or amount. */
  told(s: string) {
    const r = this.by.get(s);
    if (!r) return { symbol: s, name: this.names.get(s)!, figures: 'unknown' };
    const c = this.found.get(s)!;
    return {
      symbol: s,
      name: r.name,
      sector: r.sector,
      industry: c.figures.industry ?? null,
      currency: c.figures.currency,
      price: r.price,
      score: short(r.score),
      scores: shorten(r.scores),
      figures: each(FIGURES, k => short(c.figures[k])),
      median_of_its_sector: shorten(this.usual[r.sector] ?? {}),
      price_path_percent: each(PATH, k => short(r.measures[k])),
      price_levels: shorten(priceLevels(c)),
    };
  }

  /** What was set at the last check, in the stock's own currency, and which of it was reached. */
  before(s: string): object | null {
    const c = this.cases.get(s);
    if (!c) return null;
    const rate = this.rate(s);
    const price = this.by.get(s)?.price ?? null;
    const own = (x: number | null) => (x === null ? null : Math.round((x / rate) * 1e4) / 1e4);
    return {
      ...each(PRICES, k => own(c[k as keyof Levels])),
      day: c.day,
      review: c.review ?? 'none',
      wrong_if: c.wrong_if,
      set_by: c.by,
      reached: reached(c, price === null ? null : price * rate, this.today).map(([, text]) => text),
    };
  }

  /** What this scan makes of a stock, with what stays of the case before. */
  case(s: string): Case {
    const said = this.answers.get(s);
    const r = this.by.get(s);
    const old = this.cases.get(s) ?? null;
    const size = this.shares.get(s);
    const rate = this.rate(s);
    const results = this.found.get(s)?.figures.results_expected as Day | null | undefined;
    const base = newCase(this.today, {
      sector: this.sector(s),
      results: results && isDay(results) ? results : null,
      score: r?.score ?? null,
      scores: { ...r?.scores },
      currency: this.exchange(s).code,
      rate,
      share: size?.share ?? null,
      share_why: size?.why ?? '',
    });
    if (!said) return follow({ ...base, error: this.errors.get(s) ?? 'not checked' }, old);
    const { good, wrong } = checked(said, r?.price ?? null, this.today);
    for (const x of wrong)
      note('Scans', `${s}: left out of Claude's answer: ${x}`, { level: 'WARNING' });
    const home = (x: number | null) => (x === null ? null : x * rate);
    return follow(
      {
        ...base,
        verdict: said.verdict,
        summary: said.summary,
        price_view: 'price_view' in said ? said.price_view : '',
        news: said.news,
        for_it: 'for_it' in said ? said.for_it : [],
        against_it: 'against_it' in said ? said.against_it : [],
        sources: said.sources,
        buy_at: home(good.buy_at),
        sell_below: home(good.sell_below),
        sell_above: home(good.sell_above),
        review: good.review,
        wrong_if: said.wrong_if,
        levels_why: said.levels_why,
        left_out: wrong,
      },
      old
    );
  }
}

const byMarketSymbol = (own: ReadonlyMap<string, string>, cases: ReadonlyMap<string, Case>) =>
  new Map(
    [...own].flatMap(([s, name]) => {
      const c = cases.get(name);
      return c ? [[s, c] as const] : [];
    })
  );

/** What was read, scored, beside what the basket has: all of it, or `only` one stock. `peers` are only compared with. */
export async function marketOf(
  b: store.Basket,
  rates: Rates = {},
  found: readonly Company[] = [],
  { only = '', peers = [] as readonly Row[] } = {}
): Promise<Market> {
  const home = MARKETS[b.currency];
  const today = todayIn(home);
  const [events, known, cases, prices, strategy] = await Promise.all([
    store.events(b.id),
    store.assets(b.id),
    store.cases(b.id),
    store.prices(b.id),
    store.strategy(b.id),
  ]);
  const wanted = (s: string) => !only || s === only;
  const { rows } = overview.assets(events, prices, today);
  const held = new Set(rows.filter(x => wanted(x.symbol)).map(x => marketSymbol(home, x.symbol)));
  const buys = events.filter(e => e.kind === 'buy');
  const ever = new Set(buys.map(e => e.symbol));
  // what was sold comes back only through a search
  const own = new Map(
    [...known.keys()]
      .filter(wanted)
      .map(s => [marketSymbol(home, s), s] as const)
      .filter(([s, name]) => only || held.has(s) || !ever.has(name))
  );
  const followed = new Set([...own.keys()].filter(s => !held.has(s)));
  const weights = Object.fromEntries(COUNTS.map(k => [k, strategy[k]]));
  const since = heldSince(events);
  const notes = (name: string) => buys.filter(e => e.symbol === name && e.note).map(e => e.note);
  return new Market(
    b,
    strategy,
    own,
    new Map([...own].map(([s, name]) => [s, known.get(name)!.name || name])),
    held,
    new Map([...held].map(s => [s, notes(own.get(s)!)])),
    new Map([...held].map(s => [s, since.get(own.get(s)!)!])),
    byMarketSymbol(own, cases),
    rates,
    found,
    score(found, held, followed, weights, peers),
    today
  );
}
