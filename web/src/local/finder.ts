/**
 * Finding stocks for one basket: the scan. And the analysis of what is in it, without a scan.
 *
 * Claude reads the bio, the strategy and the names of what is held, and turns them into a few searches, each from another angle.
 * It also names companies that such searches miss, and code looks each up. Every market of the basket is screened by each search, and
 * business/ranking.ts scores all that was read, Claude's ideas and the basket's own stocks among them.
 * Claude takes what is not what the bio asks for out of the best, checks a shortlist and what is held on the web, each stock
 * once, and then says side by side how much of the basket each deserves. What it finds is saved as the case of each stock;
 * business/today.ts works out what to do from it, every day, without another scan.
 */
import * as belongs from '../advisor/belongs';
import * as comparison from '../advisor/comparison';
import * as holding from '../advisor/holding';
import * as ideas from '../advisor/ideas';
import { put, type Ask } from '../advisor/model';
import * as opinion from '../advisor/opinion';
import * as rules from '../advisor/rules';
import { words } from '../advisor/strategy';
import { proven, type Case } from '../business/case';
import { Refused } from '../business/changes';
import { daysBetween } from '../business/days';
import * as overview from '../business/overview';
import { basketVolatility } from '../business/plan';
import {
  correlation,
  inTurns,
  lost,
  measures,
  pick,
  placesIn,
  returns,
  sectorMedians,
  shortlist,
  stuck,
  volatility,
  type Measures,
  type Row,
} from '../business/ranking';
import { now as nowOf } from '../business/today';
import { asker, sha256 } from './claude';
import { db, type Saved } from './db';
import { INDUSTRIES } from './industries';
import { saved, type Run } from './jobs';
import { note } from './logs';
import {
  FIRST_TEMPLATE,
  MARKETS,
  marketSymbol,
  ownSymbol,
  place,
  stockScript,
  symbolThere,
  todayIn,
  type Market as Exchange,
} from './markets';
import { FIGURES, Market, marketOf, type Rates } from './market';
import { FIRST, readPlan, rulesOf, type Rules } from './plans';
import { refresh } from './prices';
import * as sources from './sources';
import { allIn } from './stocks';
import * as store from './store';
import { catchUp } from './sync';

/** Companies of one market: when most of so many can't be read, its source is out of reach. */
const SOME = 10;
/** At searches that let enough companies pass. */
const TRIES = 3;
/** Companies that pass, for each stock wanted. */
const ENOUGH = 3;
/** Of the best that Claude is asked about: do they belong? */
const BEST = 30;
/** Of them in one question, so that a failure loses few. */
const TOGETHER = 15;
/** Letters of what a company does, for the question which ones belong. */
const ABOUT = 300;
/** Beside the names of the searches: what Claude named itself. */
const IDEA = "Claude's idea";
/** The shortest and the longest shortlist, and stocks on it for each free place. */
const [SHORT, LONG, SPARE] = [6, 20, 1.5];
/** A correlation worth telling Claude, and how many. */
const [ALIKE, PAIRS] = [0.6, 20];
/** After this the page asks for a new analysis. */
const STALE = 7 * 86_400_000;
/** Of a saved scan: the page can't show earlier ones. */
const FORMAT = 2;

const messageOf = (e: unknown) => (e as Error).message || String(e);
const inOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

async function basketOf(id: number): Promise<{ b: store.Basket; home: Exchange }> {
  const b = await store.basket(id);
  if (!b) throw new Refused('There is no such basket');
  return { b, home: MARKETS[b.currency] };
}

// --- what a scan looks for

/** `rate`: what one unit of the market's money is worth in the basket's, in which the filters are. */
const askedIn = (a: rules.Angle, rate = 1): sources.Wanted => ({
  ...a,
  filters: a.filters.map(f => {
    const own = (x: number | null) => (x === null || f.field !== 'market_cap' ? x : x / rate);
    return { field: f.field, min: own(f.min), max: own(f.max) };
  }),
});

/** Throws when a scan could not start with these. */
export function check(b: store.Basket, r: Rules): void {
  if (r.from_bio) {
    if (!b.bio)
      throw new Refused(
        'This basket has no bio. Write what it is after, or set the filters yourself'
      );
    return;
  }
  if (!r.angles.length)
    throw new Refused(
      'Add a filter, a sector or an industry first: the scan needs to know what belongs in this basket'
    );
  for (const a of r.angles) sources.check(a);
}

/** `own`: the user's own search; null when Claude sets them from the bio, and then those that it set stay. */
export async function saveRules(b: store.Basket, own: rules.Angle | null): Promise<void> {
  const old = await rulesOf(b.id);
  const kept = old.from_bio ? old : FIRST;
  const { angles, not_covered, made_for } = own
    ? {
        angles: own.filters.length + own.sectors.length + own.industries.length ? [own] : [],
        not_covered: [],
        made_for: '',
      }
    : kept;
  const x = { ...old, from_bio: !own, angles, not_covered, made_for };
  check(b, x);
  await store.saveRules(b.id, x);
}

/** The same bio, strategy, markets and holdings keep their searches, so that a scan of the next day can be compared with this one. */
export async function mark(bio: string, how: string, where: string[], held: string[]) {
  // written as Python would: the app was in Python once, and what it saved still counts
  const quoted = (s: string) =>
    JSON.stringify(s).replace(
      /[\u007f-\uffff]/g,
      c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
    );
  const list = (some: string[]) => `[${[...some].sort(inOrder).map(quoted).join(', ')}]`;
  const { version } = rules.QUESTION;
  const text = `[${quoted(bio)}, ${quoted(how)}, ${list(where)}, ${list(held)}, ${version}]`;
  return (await sha256(text)).slice(0, 16);
}

/** What is held now: names for Claude. Never quantities or amounts. */
async function heldNames(b: store.Basket): Promise<string[]> {
  const [events, prices, known] = await Promise.all([
    store.events(b.id),
    store.prices(b.id),
    store.assets(b.id),
  ]);
  const { rows } = overview.assets(events, prices, todayIn(MARKETS[b.currency]));
  return rows.map(x => `${known.get(x.symbol)!.name || 'name unknown'} (${x.symbol})`);
}

const screen = (run: Run, m: Exchange, x: sources.Wanted) => {
  sources.check(x);
  return run.once(`screen ${m.code} ${JSON.stringify(x)}`, () =>
    sources.sourcesOf(m).screener.screen(m, x)
  );
};
const rateOf = (run: Run, of: string, to: string) =>
  run.once(`rate ${of} ${to}`, () => sources.rate(of, to));

/** Of these markets. */
async function ratesOf(run: Run, b: store.Basket, codes: Iterable<string>): Promise<Rates> {
  const out: Rates = {};
  for (const code of codes) out[code] = await rateOf(run, code, b.currency);
  return out;
}

/** Claude's searches for the bio, the strategy and what is held, tried on the markets until enough companies pass, and saved. */
async function fromBio(
  run: Run,
  ask: Ask,
  b: store.Basket,
  r: Rules,
  rates: Rates
): Promise<Rules> {
  const how = words(await store.strategy(b.id));
  const held = await heldNames(b);
  const made_for = await mark(b.bio, how, b.markets, held);
  if (r.made_for === made_for) return r;
  const places = b.markets.map(m => MARKETS[m]);
  run.step('Claude reads the bio, the strategy and what you hold');
  let best: { passed: number; rules: Rules } | null = null;
  const tried: [object, string][] = [];
  for (let i = 0; i < TRIES; i++) {
    const asked = rules.prompt({
      bio: b.bio,
      strategy: how,
      held,
      market: places.map(c => c.market).join('; '),
      currency: b.currency,
      fields: sources.FIELDS,
      industries: INDUSTRIES,
      tried,
    });
    const answer = await put<rules.Answer>(rules.QUESTION, ask, asked);
    const angles: rules.Angle[] = [];
    const wrong: string[] = [];
    const passed = new Set<string>();
    for (const angle of rules.usable(answer))
      try {
        for (const c of places) {
          const { found } = await screen(run, c, askedIn(angle, rates[c.code]));
          for (const s of found.keys()) passed.add(s);
        }
        angles.push(angle);
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        wrong.push(`${angle.name}: ${e.message}`); // a figure or sector that doesn't exist
      }
    if (angles.length && (!best || passed.size > best.passed)) {
      const { not_covered } = answer;
      best = { passed: passed.size, rules: { ...r, angles, not_covered, made_for } };
    }
    if (angles.length && passed.size >= ENOUGH * r.stocks) break;
    if (angles.length) {
      run.step(`Only ${passed.size} companies pass. Claude widens the searches`);
      wrong.push(`only ${passed.size} companies pass in all. Widen it, or drop a filter`);
    }
    tried.push([answer, wrong.join('. ') || 'there was no search in it']);
  }
  if (!best) throw new Error("Claude's filters could not be used. Try again, or set them yourself");
  return best.rules;
}

// --- what Claude names itself

interface Idea extends ideas.Idea {
  /** as the scan calls it, "" when it was not found */
  symbol: string;
  left_out: string;
}

/** The stock of a market that is meant: by its symbol, when the names agree, or by its name alone. A symbol from memory may be another company's. */
export function listing<T extends { symbol: string; name: string }>(
  m: Exchange,
  idea: { symbol: string; name: string },
  rows: readonly T[]
): T | undefined {
  const name = plain(idea.name);
  const said = name.split(' ');
  const agrees = (x: T) => {
    const its = plain(x.name).split(' ');
    const [few, many] = its.length < said.length ? [its, said] : [said, its];
    return few.every(w => many.includes(w));
  };
  const symbol = marketSymbol(m, idea.symbol);
  return (
    rows.find(x => marketSymbol(m, x.symbol) === symbol && agrees(x)) ??
    rows.find(x => plain(x.name) === name)
  );
}

/** Companies that the searches miss, looked up in the markets of the basket. A failure loses nothing: the searches still count. */
async function propose(ask: Ask, b: store.Basket, r: Rules, today: string) {
  if (!b.bio) return { found: [], error: '' };
  try {
    const answer = await put<ideas.Answer>(
      ideas.QUESTION,
      ask,
      ideas.prompt({
        bio: b.bio,
        strategy: words(await store.strategy(b.id)),
        held: await heldNames(b),
        markets: b.markets.map(m => [m, MARKETS[m].market]),
        searches: r.angles.map(({ name, filters, sectors, industries }) => ({
          name,
          filters,
          sectors,
          industries,
        })),
        today,
      })
    );
    const found: Idea[] = [];
    for (const x of ideas.usable(answer)) {
      const m = b.markets.includes(x.market) ? MARKETS[x.market] : undefined;
      const row = m && listing(m, x, await allIn(m));
      const symbol = row ? marketSymbol(m, row.symbol) : '';
      const left_out = !m
        ? 'It is in none of the markets of this basket'
        : row
          ? ''
          : `There is no such stock in ${m.market}`;
      found.push({ ...x, symbol, left_out });
    }
    return { found, error: '' };
  } catch (e) {
    return { found: [], error: messageOf(e) };
  }
}

// --- reading the markets

/** One reads at a time, over all baskets and tabs: a source refuses who asks too much. */
const alone = <T>(work: () => Promise<T>): Promise<T> =>
  navigator.locks.request('stock-baskets yahoo', work) as Promise<T>;

/** Figures and prices of these, market by market. */
async function readAll(
  run: Run,
  symbols: readonly string[],
  at: (s: string) => Exchange,
  done?: (ready: number) => void
): Promise<sources.Company[]> {
  const out: sources.Company[] = [];
  let before = 0;
  for (const c of new Set(symbols.map(at))) {
    const some = symbols.filter(s => at(s) === c);
    const start = before;
    out.push(
      ...(await run.once(`read ${c.code}`, () =>
        sources.companies(c, some, n => done?.(start + n))
      ))
    );
    before = out.length;
  }
  return out;
}

/** A refusal of a source must not look like a poor market. */
function enough(got: number, read: number, wanted: number, of = wanted, where = '') {
  if (got * 2 < of)
    throw new Error(
      `There is data for only ${read} of ${wanted} companies${where}. Try again later`
    );
}

/** What each market's source stopped giving since the last scan that lacked nothing, in words. Throws when no pick can do without it. */
async function missing(b: store.Basket, market: Market): Promise<string[]> {
  const whole = (await store.scans(b.id)).filter(
    x => x.format === FORMAT && !(x as LastScan).missing?.length
  );
  const before = (whole.at(-1) as LastScan | undefined)?.stocks ?? [];
  const out: string[] = [];
  for (const m of Object.values(MARKETS)) {
    const now = market.rows.filter(x => market.exchange(x.symbol) === m);
    const { figures, needed } = lost(before, now, market.strategy);
    if (!figures.length) continue;
    const { name } = sources.sourcesOf(m).fundamentals;
    const text = `${m.market}: ${name} no longer gives ${figures.join(', ')} for most companies`;
    if (needed.length)
      throw new Error(
        `${text}. A scan needs ${needed.join(', ')}, so nothing was changed. Try again later, or take that market out of the basket`
      );
    note('Scans', `${b.name}: ${text}`, { level: 'WARNING' });
    out.push(text);
  }
  return out;
}

/** How much each index of the basket moves, in % a year. */
const indexMoves = (run: Run, b: store.Basket) =>
  Promise.all(
    b.indexes.map(async ({ symbol, name }) => {
      const closes = await run
        .once(`index ${symbol}`, () => sources.indexCloses(symbol))
        .catch(() => new Map()); // only for a figure beside the others
      return { name, volatility: volatility([...returns(closes).values()]) };
    })
  );

async function readMarkets(
  run: Run,
  b: store.Basket,
  r: Rules,
  rates: Rates,
  asked: ReturnType<typeof propose>
) {
  const home = MARKETS[b.currency];
  const mine = await marketOf(b, rates);
  const last = (c: Exchange) => (c === home ? 0 : c.code === 'USD' ? 1 : 2);
  const places = b.markets.map(m => MARKETS[m]).sort((x, y) => last(x) - last(y));
  const taken = new Set([...mine.names.values()].map(plain).filter(Boolean));
  const byAngle = new Map<string, Set<string>>();
  const angles: object[] = [];
  const lists: [symbol: string, name: string][][] = [];
  const of = new Map<string, Exchange>(); // the market of each stock
  for (const a of r.angles) {
    let passed = 0;
    const mineOf = byAngle.get(a.name) ?? new Set<string>();
    byAngle.set(a.name, mineOf);
    for (const c of places) {
      run.step(`Screening ${c.market}`);
      const { total, found } = await screen(run, c, askedIn(a, rates[c.code]));
      passed += total;
      for (const s of found.keys()) {
        if (!of.has(s)) of.set(s, c);
        mineOf.add(s);
      }
      lists.push([...found]);
    }
    angles.push({ ...a, passed });
  }
  // a company listed in several markets is read once: in the home one first, then in the US
  const company = new Map<string, string>();
  const at = ([s]: [string, string]) => places.indexOf(of.get(s)!);
  for (const [s, name] of lists.flat().sort((x, y) => at(x) - at(y)))
    if (!company.has(plain(name) || s)) company.set(plain(name) || s, s);
  const single = new Set(company.values());
  const screened = shareOut(
    lists.map(some =>
      some.filter(([s, name]) => single.has(s) && !taken.has(plain(name))).map(([s]) => s)
    ),
    sources.MOST
  );
  run.step('Claude looks for companies that these searches miss');
  const { found: named, error: ideas_error } = await asked;
  for (const x of named) {
    if (x.left_out) continue;
    const same = plain(x.name);
    x.symbol = company.get(same) ?? x.symbol;
    if (mine.own.has(x.symbol) || taken.has(same)) {
      x.left_out = 'It is in the basket already';
      continue;
    }
    if (!of.has(x.symbol)) of.set(x.symbol, MARKETS[x.market]);
    byAngle.set(IDEA, (byAngle.get(IDEA) ?? new Set()).add(x.symbol));
  }
  const proposed = [...(byAngle.get(IDEA) ?? [])];
  if (!screened.length && !proposed.length && !mine.own.size)
    throw new Refused('No stock passes these filters. Loosen one');
  // the basket's own are scored too, whether or not they pass; only stocks can be known to a source
  const known = await store.assets(b.id);
  const extra = [...mine.own].filter(([, name]) => isStock(known.get(name)!)).map(([s]) => s);
  for (const s of extra) of.set(s, mine.exchange(s));
  for (const s of mine.own.keys()) {
    const { code } = mine.exchange(s);
    rates[code] ??= await rateOf(run, code, home.code);
  }
  const wanted = [...new Set([...screened, ...proposed, ...extra])];
  run.step(`Reading ${wanted.length} companies`);
  const read = await readAll(
    run,
    wanted,
    s => of.get(s)!,
    n => run.step(`Read ${n} of ${wanted.length} companies`)
  );
  const there = new Set(screened);
  const got = read.filter(x => x.closes.size && there.has(x.symbol)).length;
  enough(got, read.length, wanted.length, screened.length);
  for (const c of places) {
    const asked = screened.filter(x => of.get(x) === c);
    const came = read.filter(x => x.closes.size && there.has(x.symbol) && of.get(x.symbol) === c);
    if (asked.length >= SOME)
      enough(came.length, came.length, asked.length, asked.length, ` in ${c.market}`);
  }
  const market = await marketOf(b, rates, read);
  const lacks = await missing(b, market);
  for (const x of market.rows)
    x.angles = [...byAngle].filter(([, symbols]) => symbols.has(x.symbol)).map(([name]) => name);
  for (const x of market.rows)
    if (!x.own && !x.why_not) x.why_not = stuck(x.measures, x.angles.includes(IDEA));
  for (const x of named)
    if (!x.left_out && !market.found.has(x.symbol)) x.left_out = 'There are no figures for it';
  const about = {
    ideas: named,
    ideas_error,
    format: FORMAT,
    at: store.now(),
    day: todayIn(home),
    rules: r,
    strategy: mine.strategy,
    angles,
    read: read.length,
    missing: lacks,
    not_compared: [...mine.own].filter(([s]) => !market.found.has(s)).map(([, name]) => name),
    indexes: await indexMoves(run, b),
  };
  return { market, about };
}

export const isStock = (a: { kind: string }) => a.kind.toLowerCase() === 'stock';

// --- what Claude says of the stocks

/** Fills `market.foreign` from the best new stocks. A failure loses nothing: the shortlist is still checked. Returns why it failed. */
async function takeOut(run: Run, ask: Ask, market: Market): Promise<string> {
  const best = inTurns(market.rows, market.strategy)
    .slice(0, BEST)
    .map(r => r.symbol);
  if (!best.length) return '';
  run.step(`Claude looks which of the best ${best.length} are what the bio asks for`);
  const told = best.map(symbol => {
    const { industry, business } = market.found.get(symbol)!.figures;
    const does = String(business ?? '').slice(0, ABOUT);
    return { symbol, name: market.by.get(symbol)!.name, industry: industry ?? null, does };
  });
  const held = [...market.held].sort(inOrder).map(s => `${market.names.get(s)} (${s})`);
  let error = '';
  const one = async (some: typeof told) => {
    try {
      const asked = belongs.prompt(market.basket.bio, held, some);
      const { out } = await put<belongs.Answer>(belongs.QUESTION, ask, asked);
      for (const { symbol, why } of out)
        if (some.some(x => x.symbol === symbol)) market.foreign.set(symbol, why);
    } catch (e) {
      error = messageOf(e);
    }
  };
  const parts = Array.from({ length: Math.ceil(told.length / TOGETHER) }, (_, i) =>
    told.slice(i * TOGETHER, (i + 1) * TOGETHER)
  );
  await Promise.all(parts.map(one));
  return error;
}

/** Each stock once, on the web: does something speak against buying it, or does the reason for holding it still stand? And at which prices to act. */
async function checkAll(run: Run, ask: Ask, market: Market, todo: string[]): Promise<void> {
  const { bio } = market.basket;
  let ready = 0;
  run.step(`Claude checks ${todo.length} stocks: ${todo.join(', ')}`);
  const checks = todo.map(s => ({
    symbol: market.own.get(s) ?? s,
    name: market.names.get(s) ?? market.by.get(s)?.name ?? '',
    done: false,
    verdict: '',
    summary: '',
    error: '',
  }));
  run.tell(checks);
  const one = async (s: string, i: number) => {
    const told = market.told(s); // these search the web: never amounts
    const where = market.exchange(s).market;
    try {
      if (market.held.has(s)) {
        const [notes, before] = [market.notesOf(s), market.before(s)];
        const asked = holding.prompt(
          told,
          notes,
          market.since.get(s)!,
          before,
          bio,
          market.how,
          where,
          market.today
        );
        market.answers.set(s, await put<holding.Answer>(holding.QUESTION, ask, asked));
      } else {
        const asked = opinion.prompt(told, bio, market.how, where, market.today);
        market.answers.set(s, await put<opinion.Answer>(opinion.QUESTION, ask, asked));
      }
    } catch (e) {
      market.errors.set(s, messageOf(e));
    }
    const { verdict = '', summary = '' } = market.answers.get(s) ?? {};
    checks[i] = { ...checks[i], done: true, verdict, summary, error: market.errors.get(s) ?? '' };
    run.tell(checks);
    run.step(`Claude checked ${++ready} of ${todo.length} stocks`);
  };
  await Promise.all(todo.map(one));
  // Claude is out of reach or over its limit: nothing was learnt, so nothing may be saved
  if (todo.length && !market.answers.size)
    throw new Error(
      `No stock could be checked, so nothing was changed. ${market.errors.get(todo[0])}`
    );
}

/** The comparison, with its shares put into `market`; or why there is none. */
async function giveShares(run: Run, ask: Ask, market: Market, r: Rules, couldBuy: Row[]) {
  run.step('Claude compares them and says how much of the basket each deserves');
  try {
    const compared = await compare(ask, market, r, couldBuy);
    market.shares = new Map(compared.shares.map(x => [x.symbol, x]));
    return { comparison: compared, comparison_error: '' };
  } catch (e) {
    return { comparison: null, comparison_error: messageOf(e) };
  }
}

async function compare(ask: Ask, market: Market, r: Rules, couldBuy: Row[]) {
  const against = market.against();
  const fresh = couldBuy.map(x => x.symbol).filter(s => !against.has(s));
  const both = [...[...market.held].sort(inOrder), ...fresh];
  if (!both.length) throw new Error('There is no stock to compare');
  const told = both.map(s => {
    const answer = market.answers.get(s);
    return {
      ...market.told(s),
      held: market.held.has(s),
      held_days: market.held.has(s) ? daysBetween(market.since.get(s)!, market.today) : null,
      found_by: (market.by.get(s)?.angles ?? []).filter(x => x !== IDEA), // its own idea must not count for more
      check: answer ? { ...answer, sources: undefined, version: undefined } : 'not checked',
    };
  });
  const alike: [number, string][] = [];
  const moving = both.filter(s => market.moves.has(s));
  for (const [i, a] of moving.entries())
    for (const z of moving.slice(i + 1)) {
      const x = correlation(market.moves.get(a)!, market.moves.get(z)!);
      if (x !== null && x > ALIKE) alike.push([x, `${a} and ${z} ${Math.round(x * 100) / 100}`]);
    }
  alike.sort((a, z) => z[0] - a[0]);
  const limits = {
    stocks: r.stocks,
    most_in_one_stock_percent: r.max_share,
    most_in_one_sector_percent: r.max_sector,
    cash_to_keep_percent: r.min_cash,
  };
  const pairs = alike.slice(0, PAIRS).map(([, text]) => text);
  const asked = comparison.prompt(market.basket.bio, market.how, limits, told, pairs);
  const answer = await put<comparison.Answer>(comparison.QUESTION, ask, asked);
  return comparison.usable(answer, market.held, new Set(fresh));
}

/** Of the basket, in % a year: as it is, and after all that is to do now. */
async function volatilityOf(market: Market) {
  const { lines } = nowOf(await readPlan(market.basket), market.today);
  const of = new Map([...market.own].map(([s, name]) => [name, s]));
  const at = (k: 'share_now' | 'share_after') => {
    if (lines.some(x => x[k] === null)) return null;
    const shares = new Map(lines.map(x => [of.get(x.symbol) ?? '', x[k]! / 100]));
    return basketVolatility(shares, market.moves);
  };
  return { now: at('share_now'), after: at('share_after') };
}
const UNKNOWN = { now: null, after: null };

function tell(market: Market) {
  const { name } = market.basket;
  for (const [s, why] of market.foreign)
    note('Scans', `${name}: ${s} left out, not for this basket: ${why}`);
  for (const [s, o] of market.answers)
    note('Scans', `${name}: Claude on ${s}, ${o.verdict}: ${o.summary}`);
}

// --- the jobs

/** Of all the markets, for the whole basket. */
export async function scan(run: Run): Promise<void> {
  const { b, home } = await basketOf(run.id);
  const ask = asker(run);
  run.step('Waiting for another scan');
  const { market, about, r } = await alone(async () => {
    const rates = await ratesOf(run, b, b.markets);
    let r = await rulesOf(b.id);
    check(b, r);
    if (r.from_bio) {
      const made = await fromBio(run, ask, b, r, rates);
      if (made !== r) await store.saveRules(b.id, made);
      r = made;
    }
    return { ...(await readMarkets(run, b, r, rates, propose(ask, b, r, todayIn(home)))), r };
  });
  const bio_error = b.bio ? await takeOut(run, ask, market) : '';
  const held = new Map([...market.held].map(s => [s, market.sector(s)]));
  const fits = { held, stocks: r.stocks };
  const size = Math.min(LONG, Math.max(SHORT, Math.ceil(SPARE * placesIn(fits))));
  const chosen = shortlist(
    market.rows,
    fits,
    market.moves,
    size,
    market.against(),
    market.strategy
  );
  const couldBuy = market.rows.filter(x => chosen.includes(x) || x.own);
  const todo = [...[...market.held].sort(inOrder), ...couldBuy.map(x => x.symbol)];
  await checkAll(run, ask, market, todo);
  const compared = await giveShares(run, ask, market, r, couldBuy);

  await catchUp(); // what another device changed meanwhile, or saving this is a conflict
  await market.readCasesAgain();
  const cases = new Map(todo.map(s => [s, market.case(s)]));
  const isGone = (s: string) => cases.get(s)!.verdict === 'broken' && proven(cases.get(s)!);
  const staying = new Map([...held].filter(([s]) => !isGone(s)));
  couldBuy.sort(
    (x, y) =>
      (cases.get(y.symbol)!.share ?? 0) - (cases.get(x.symbol)!.share ?? 0) ||
      (y.score ?? 0) - (x.score ?? 0) ||
      inOrder(x.symbol, y.symbol)
  );
  const against = market.against();
  const picks = pick(couldBuy, { held: staying, stocks: r.stocks }, market.moves, against).map(
    x => x.symbol
  );
  const scanId = await store.write(async () => {
    await saved(b.id);
    await keep(market, home, cases, picks);
    return store.saveScan(b.id, {
      ...about,
      bio_error,
      ...compared,
      checked: market.answers.size,
      volatility: UNKNOWN,
      stocks: market.rows.map(x => shown(market, x)),
    });
  });
  tell(market);
  note('Scans', `${b.name}: scan finished, ${picks.length} new stocks picked`);
  run.step('Fetching the prices of what is followed');
  await refresh(b.id);
  await db.scans.update(scanId, { 'scan.volatility': await volatilityOf(market) } as object);
}

/**
 * Saves the case of what is in the basket and of the picks, which are followed from now on. What an earlier scan put there and
 * this one didn't pick goes out again. The basket may have changed while the scan ran.
 */
async function keep(market: Market, home: Exchange, cases: Map<string, Case>, picks: string[]) {
  const { id } = market.basket;
  const known = await store.assets(id);
  const bought = new Set((await store.events(id)).map(e => e.symbol));
  for (const s of picks) {
    if (market.own.has(s)) continue;
    const at = market.exchange(s);
    const symbol = ownSymbol(home, at, symbolThere(at, s));
    market.own.set(s, symbol);
    if (known.has(symbol)) continue;
    const { name } = market.by.get(s)!;
    const script = stockScript(home, FIRST_TEMPLATE, symbol);
    await store.addAsset(id, { symbol, name, kind: 'Stock', script }, market.today);
    cases.set(s, { ...cases.get(s)!, found: true });
  }
  for (const [s, symbol] of [...market.own]) {
    const old = market.cases.get(s);
    if (!old?.found || old.by === 'you' || picks.includes(s)) continue;
    if (!known.has(symbol) || bought.has(symbol)) continue;
    await store.deleteAsset(id, symbol);
    market.own.delete(s);
  }
  await saveCases(market, cases);
}

/** Of what is still in the basket. */
async function saveCases(market: Market, cases: ReadonlyMap<string, Case>) {
  const there = await store.assets(market.basket.id);
  const mine = [...market.own].flatMap(([s, name]) => {
    const c = cases.get(s);
    return c && there.has(name) ? [[name, c] as const] : [];
  });
  await store.saveCases(market.basket.id, new Map(mine));
}

/** A stock of the scan, as it is saved. */
function shown(market: Market, r: Row) {
  const size = market.shares.get(r.symbol);
  const { currency, industry } = market.found.get(r.symbol)!.figures;
  return {
    ...r,
    currency,
    industry: industry || '',
    own: market.own.get(r.symbol) ?? '',
    opinion: market.answers.get(r.symbol) ?? null,
    opinion_error: market.errors.get(r.symbol) ?? '',
    share: size?.share ?? null,
    share_why: size?.why ?? '',
  };
}

/** What the page and an analysis read of a saved scan. */
type LastScan = Saved & {
  stocks: (Row & { currency: string })[];
  /** see `missing`; not in the first scans */
  missing?: string[];
};

export async function lastScan(id: number): Promise<LastScan | null> {
  const x = await store.lastScan(id);
  return x?.format === FORMAT ? (x as LastScan) : null;
}

/** What Claude last said of the whole basket, in a scan or an analysis, whichever is newer. */
export async function onTheWhole(id: number) {
  const [scan, analysis] = await Promise.all([lastScan(id), store.lastAnalysis(id)]);
  let found = analysis;
  if (scan && (!found || found.at < scan.at)) {
    const { at, comparison, comparison_error, volatility, indexes } = scan;
    found = { at, comparison, comparison_error, volatility, indexes, scored_against: at };
  }
  return found && { ...found, old: Date.now() - Date.parse(found.at) > STALE };
}

/**
 * What was read, scored against the companies of the last scan: the basket's own are too few to rank. Without a scan the scores
 * are unknown.
 */
async function againstLast(b: store.Basket, rates: Rates, found: sources.Company[], only = '') {
  const mine = new Set(found.map(x => x.symbol));
  const peers = ((await lastScan(b.id))?.stocks ?? [])
    .filter(x => Object.keys(x.scores).length && !mine.has(x.symbol))
    .map(x => ({ ...x, scores: {}, score: null }));
  const market = await marketOf(b, rates, found, { only, peers });
  if (!peers.length)
    for (const r of market.rows) {
      r.scores = Object.fromEntries(Object.keys(r.scores).map(k => [k, null]));
      r.score = null;
    }
  return market;
}

/** Checks and compares what is held and followed. It adds no stock and takes none out. */
export async function analyze(run: Run): Promise<void> {
  const { b, home } = await basketOf(run.id);
  const ask = asker(run);
  const r = await rulesOf(b.id);
  const mine = await marketOf(b);
  const known = await store.assets(b.id);
  const of = new Map([...mine.own.keys()].map(s => [s, mine.exchange(s)]));
  const wanted = [...mine.own].filter(([, name]) => isStock(known.get(name)!)).map(([s]) => s);
  run.step('Waiting for another scan');
  const market = await alone(async () => {
    run.step(`Reading ${wanted.length} companies`);
    const codes = new Set([...[...of.values()].map(c => c.code), home.code]);
    const rates = await ratesOf(run, b, codes);
    const read = await readAll(run, wanted, s => of.get(s)!);
    enough(read.filter(x => x.closes.size).length, read.length, wanted.length);
    return againstLast(b, rates, read);
  });
  const followed = market.rows.filter(x => x.own);
  const todo = [...[...market.held].sort(inOrder), ...followed.map(x => x.symbol)];
  await checkAll(run, ask, market, todo);
  const compared = await giveShares(run, ask, market, r, followed);
  const indexes = compared.comparison ? await indexMoves(run, b) : [];
  // the user may have set prices or taken a stock out while it ran
  await catchUp(); // what another device changed meanwhile, or saving this is a conflict
  await market.readCasesAgain();
  const cases = new Map(todo.map(s => [s, market.case(s)]));
  const analysisId = await store.write(async () => {
    await saved(b.id);
    await saveCases(market, cases);
    if (!compared.comparison) return null; // what was said of the whole before stays
    const scored_against = (await lastScan(b.id))?.at ?? null;
    const about = { at: store.now(), indexes, scored_against, volatility: UNKNOWN };
    return store.saveAnalysis(b.id, { ...about, ...compared });
  });
  tell(market);
  if (analysisId === null)
    throw new Error(`The stocks were checked, but not compared. ${compared.comparison_error}`);
  const volatility = await volatilityOf(market);
  await store.write(() =>
    db.analyses.update(analysisId, { 'analysis.volatility': volatility } as object)
  );
  note('Scans', `${b.name}: analysis finished`);
}

/** Only the check of one stock of the basket, with today's news and price. */
export async function checkOne(run: Run): Promise<void> {
  const { b, home } = await basketOf(run.id);
  const s = marketSymbol(home, run.symbol);
  const { market: c } = place(home, run.symbol);
  run.step('Waiting for another scan');
  const market = await alone(async () => {
    run.step(`Reading ${run.symbol}`);
    const rates = await ratesOf(run, b, [c.code]);
    return againstLast(b, rates, await readAll(run, [s], () => c), run.symbol);
  });
  await checkAll(run, asker(run), market, [s]);
  await catchUp(); // what another device changed meanwhile, or saving this is a conflict
  await market.readCasesAgain();
  const cases = new Map([[s, market.case(s)]]);
  await store.write(async () => {
    await saved(b.id);
    await saveCases(market, cases);
  });
}

// --- one company

/** What a company does and its figures as they are now, beside the medians of its sector in the last scan. */
export async function company(b: store.Basket, symbol: string) {
  const home = MARKETS[b.currency];
  const { market } = place(home, symbol);
  const [found] = await sources.companies(market, [marketSymbol(home, symbol)]);
  if (!found) throw new Refused(`There are no figures for ${symbol}`);
  const f = found.figures;
  const last = await lastScan(b.id);
  const same: Measures[] = (last?.stocks ?? [])
    .filter(x => x.sector === f.sector)
    .map(x => x.measures);
  const known = FIGURES.filter(k => k !== 'results_expected').map(k => [k, f[k] ?? null]);
  return {
    at: store.now(),
    source: sources.sourcesOf(market).fundamentals.name,
    sector: f.sector || '',
    industry: f.industry || '',
    business: f.business || '',
    currency: f.currency,
    results_expected: f.results_expected ?? null,
    loss: Number(f.earnings_per_share ?? 0) < 0,
    figures: { ...measures(found), ...Object.fromEntries(known) } as Measures,
    medians: f.sector ? sectorMedians(same) : {},
    medians_at: last?.at ?? null,
  };
}

// --- names

/** In a company's name, and different from one market's list to the other's. */
const FORMS = new Set(
  'plc inc incorporated corp corporation co company ltd limited se ag sa nv spa adr the public'.split(
    ' '
  )
);

/** A company's name without its legal form: Apple Inc. and Apple are one company, and N.V. is NV. */
export function plain(name: string): string {
  const text = name
    .toLowerCase()
    .replaceAll('.', '')
    .replace(/(?<![\p{L}\p{N}_])class [\p{L}\p{N}_](?![\p{L}\p{N}_])/gu, ' ')
    .replace(/[^\p{L}\p{N}_ ]/gu, ' ');
  const all = text.split(/\s+/).filter(Boolean);
  return all.filter(w => !FORMS.has(w)).join(' ') || all.join(' ');
}

/** An equal part of each list, from its start; what one leaves goes to the others. */
export function shareOut(lists: readonly (readonly string[])[], most: number): string[] {
  const out = new Set<string>();
  let left = lists.map(some => some.values());
  while (left.length && out.size < most)
    left = left.filter(some => {
      let next = some.next();
      while (!next.done && out.has(next.value)) next = some.next();
      if (next.done) return false;
      if (out.size < most) out.add(next.value);
      return true;
    });
  return [...out];
}
