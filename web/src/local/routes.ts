/** What the pages and Claude's tools ask. Each route checks the input, calls the code and returns its answer. */
import { SyncApiError } from 'wealth-sync';
import { ofOne, type Answer as Compared } from '../advisor/comparison';
import { put, Unusable } from '../advisor/model';
import * as advice from '../advisor/strategy';
import { COUNTS, words, type Strategy } from '../advisor/strategy';
import { newCase, setByUser } from '../business/case';
import { Refused, Short } from '../business/changes';
import { addDays, type Day } from '../business/days';
import type { Closes } from '../business/growth';
import * as overview from '../business/overview';
import { now as nowOf } from '../business/today';
import { read as readUpload } from '../business/upload';
import * as backup from './backup';
import * as bridge from './bridge';
import * as claude from './claude';
import type { Index } from './db';
import * as finder from './finder';
import { INDUSTRIES } from './industries';
import {
  dayOf,
  maybeDay,
  maybeNumber,
  maybeTexts,
  number,
  symbolOf,
  text,
  type Body,
} from './input';
import * as jobs from './jobs';
import * as logs from './logs';
import { marketOf } from './market';
import {
  currencies,
  FIRST_TEMPLATE,
  INDEXES,
  indexScript,
  indexSymbol,
  MARKETS,
  markets,
  marketSymbol,
  ownSymbol,
  place,
  stockScript,
  symbolThere,
  TEMPLATES,
  todayIn,
  type Market,
} from './markets';
import { codeState, NoAnswer, saveCode } from './net';
import { unread } from './news';
import { angleOf, readPlan, rulesOf } from './plans';
import { refresh } from './prices';
import { run, ScriptError } from './scripts';
import { FIELDS, figures, SECTORS } from './sources';
import * as stocks from './stocks';
import * as store from './store';
import { away, state as syncState, sync } from './sync';
import * as watch from './watch';

/** More lines than that can't be read in a chart. */
const MOST_INDEXES = 5;
const LIMITS = ['stocks', 'max_share', 'max_sector', 'min_cash', 'part_shares'] as const;
/** Twice the time between two looks at the prices. */
const LATE = 60 * 60_000;

/** Said when a text is for the user, and logged as a refusal. */
const isExpected = (e: unknown) =>
  [Refused, ScriptError, NoAnswer, Unusable].some(known => e instanceof known);

interface Asked {
  /** the basket's */
  id: number;
  event: number;
  symbol: string;
  body: Body;
  query: URLSearchParams;
}
type Route = (x: Asked) => unknown;

// --- what several routes need

async function find(id: number): Promise<{ b: store.Basket; home: Market; today: Day }> {
  const b = await store.basket(id);
  if (!b) throw new Refused('There is no such basket');
  const home = MARKETS[b.currency];
  return { b, home, today: todayIn(home) };
}

function currencyOf(code: string): Market {
  const found = currencies.find(c => c.code === code);
  if (!found) throw new Refused(`Choose a currency: ${currencies.map(c => c.code).join(', ')}`);
  return found;
}

/** The closes of each one that the basket is compared with, by its symbol. */
async function indexPrices(b: store.Basket): Promise<Closes> {
  const saved = await store.prices(0);
  return new Map(
    b.indexes.map(i => [i.symbol, saved.get(store.indexKey(i.symbol, b.currency)) ?? new Map()])
  );
}

const lastOf = (days: Iterable<Day>): Day | null =>
  [...days].reduce<Day | null>((a, b) => (a === null || b > a ? b : a), null);

async function nowIn(b: store.Basket, today: Day) {
  const [plan, alerts] = await Promise.all([readPlan(b), store.alerts(b.id)]);
  const open = alerts.filter(a => a.gone === null);
  const told = open.map(a => ({ ...a, day: todayIn(MARKETS[b.currency], new Date(a.at)) }));
  return {
    ...nowOf(plan, today, told),
    // the other alerts are lines of the plan, or shown with the prices
    no_news: open.filter(a => a.cause === 'no_news').map(({ symbol, text }) => ({ symbol, text })),
  };
}

async function head(b: store.Basket, today: Day) {
  const [events, closes, indexes, fetches, plan] = await Promise.all([
    store.events(b.id),
    store.prices(b.id),
    indexPrices(b),
    store.fetches(0),
    nowIn(b, today),
  ]);
  const { index_growth, ...x } = overview.summary(events, closes, indexes, today);
  return {
    ...b,
    ...x,
    indexes: b.indexes.map(i => ({
      ...i,
      ...index_growth[i.symbol],
      day: lastOf(indexes.get(i.symbol)!.keys()),
      error: events.length ? (fetches.get(store.indexKey(i.symbol, b.currency))?.error ?? '') : '',
    })),
    to_do: plan.to_do,
  };
}

function knownMarkets(codes: string[]): string[] {
  const unknown = codes.filter(c => !(c in MARKETS));
  const all = Object.keys(MARKETS);
  if (unknown.length)
    throw new Refused(`No such market: ${unknown.join(', ')}. There are: ${all.join(', ')}`);
  return all.filter(c => codes.includes(c));
}

/** Yahoo's symbols and names. Those of `now` stay as they are: the page sends them back by Yahoo's symbol. */
async function indexesOf(
  home: Market,
  typed: string[] | null,
  now: Index[] = []
): Promise<Index[] | null> {
  if (typed === null) return null;
  const out = new Map<string, Index>();
  for (const x of typed) {
    const found = now.find(i => i.symbol === x) ?? (await indexOf(home, x));
    out.set(found.symbol, { symbol: found.symbol, name: found.name });
  }
  if (out.size > MOST_INDEXES)
    throw new Refused(`A basket can be compared with ${MOST_INDEXES} at most`);
  return [...out.values()];
}

/** One that is not listed is tried first: without prices there is no comparison. */
async function indexOf(home: Market, typed: string): Promise<Index> {
  if (!typed.trim()) throw new Refused('Say what to compare with: a symbol is empty');
  const symbol = indexSymbol(home, typed);
  if (INDEXES[symbol]) return { symbol, name: INDEXES[symbol] };
  try {
    const { name } = await tryScript(indexScript(symbol, home.code), home);
    return { symbol, name: name || symbol };
  } catch (e) {
    if (isExpected(e)) throw new Refused(`Can't compare with ${typed}: ${(e as Error).message}`);
    throw e;
  }
}

function tryScript(script: string, home: Market) {
  const today = todayIn(home);
  return run(script, addDays(today, -10), today, home.code);
}

/** A stock as the basket keeps it: TCS, also when TCS.NS was typed. */
async function stock(
  b: store.Basket,
  symbol: string,
  name = '',
  script: string | null = null
): Promise<store.Asset> {
  const home = MARKETS[b.currency];
  const { market, there } = place(home, symbol);
  const own = ownSymbol(home, market, there);
  if (script === null && !b.markets.includes(market.code))
    throw new Refused(
      `This basket doesn't buy in ${market.market}. Add the market under Edit first`
    );
  return {
    symbol: own,
    name: name || (await stocks.nameOf(home, own)),
    kind: 'Stock',
    script: script ?? stockScript(home, FIRST_TEMPLATE, own),
  };
}

/** Under which symbol the basket has this stock already (TCS or TCS.NS), or "". */
async function inBasket(b: store.Basket, symbol: string): Promise<string> {
  const known = [...(await store.assets(b.id)).keys()];
  const home = MARKETS[b.currency];
  const same = (s: string) => marketSymbol(home, s) === marketSymbol(home, symbol);
  return known.find(s => s === symbol) ?? known.find(same) ?? '';
}

/** Now, so that the page is right at once. What the user changed is saved either way. */
async function fetchNow(id: number, symbol: string, again = false) {
  await refresh(id, symbol, again);
  return { prices_error: (await store.fetches(id)).get(symbol)?.error ?? '' };
}

const ok = { ok: true };

// --- one basket

async function show({ id }: Asked) {
  const { b, home, today } = await find(id);
  const [events, known, closes, compared, bios, strategies, fetches, read] = await Promise.all([
    store.events(id),
    store.assets(id),
    store.prices(id),
    indexPrices(b),
    store.bios(id),
    store.strategies(id),
    store.fetches(id),
    store.news(id),
  ]);
  const { rows, cash } = overview.assets(events, closes, today);
  const did = overview.contributions(events, closes, today);
  const units = overview.moneyLines(events, closes, today);
  const firstBuy = new Map<string, Day>();
  for (const e of events)
    if (e.kind === 'buy' && !(firstBuy.get(e.symbol)! <= e.day)) firstBuy.set(e.symbol, e.day);
  const log = [
    ...events
      .filter(e => e.kind !== 'split' || e.day > (firstBuy.get(e.symbol) ?? '9'))
      .map(e => ({ ...e, type: 'event', by_script: e.id < 0, ...units.get(e.id) })),
    ...bios.map(g => ({ type: 'bio', id: g.id, day: g.day, bio: g.bio, note: g.note })),
    ...strategies.map(g => ({ ...g, type: 'strategy', strategy: words(g.strategy) })),
  ];
  // the newest first; on one day, as recorded: the bio, then what the money was for
  const isEvent = (x: { type: string }) => Number(x.type === 'event');
  log.sort(
    (a, z) => (a.day < z.day ? 1 : a.day > z.day ? -1 : 0) || isEvent(z) - isEvent(a) || z.id - a.id
  );

  // markets close at different hours and holidays: only where all is of one market is a day behind already old
  const symbols = [...known.keys()];
  const oneMarket =
    compared.size > 0 &&
    [...compared.keys()].every(s => s in home.indexes) &&
    symbols.every(s => place(home, s).market === home);
  const newest = lastOf([...compared.values()].flatMap(x => [...x.keys()])) ?? '';
  const oldest = oneMarket ? newest : addDays(today, -5);

  /** What is known of an asset beside its figures. */
  const about = (symbol: string) => {
    const asset = known.get(symbol)!;
    const got = fetches.get(symbol) ?? { at: null, error: '' };
    const days = closes.get(symbol);
    const last = lastOf(days?.keys() ?? []);
    const news = read.get(symbol);
    return {
      ...asset,
      currency: place(home, symbol).market.code,
      price_day: last,
      price: last === null ? null : days!.get(last)!,
      price_old: last !== null && last < oldest,
      prices_at: got.at,
      prices_error: got.error,
      news: news ? { day: news.day, error: news.error, heard: news.heard } : null,
      prices_late: Boolean(asset.script) && !(Date.now() - Date.parse(got.at ?? '') <= LATE),
    };
  };

  const held = new Set(rows.map(r => r.symbol));
  const [rules, cases] = await Promise.all([rulesOf(id), store.cases(id)]);
  const drawn = overview.chart(events, closes, compared, today);
  const yearly = overview.yearly(events, closes, compared, today);
  const now = await nowIn(b, today);
  const whole = await finder.onTheWhole(id);
  const beside = (whole as { comparison?: Compared | null } | null)?.comparison;
  return {
    ...(await head(b, today)),
    today,
    now: {
      ...now,
      lines: now.lines.map(x => ({
        ...x,
        in_basket: beside ? ofOne(beside, marketSymbol(home, x.symbol)) : null,
      })),
    },
    looked: {
      at: (await store.watched()).get(id) ?? null,
      late: (await overdue()).has(id),
      tells: !away(),
    },
    whole,
    news_unread: await unread(b),
    strategy: await store.strategy(id),
    limits: Object.fromEntries(LIMITS.map(k => [k, rules[k]])),
    assets: rows.map(r => ({ ...about(r.symbol), ...r })),
    others: symbols
      .filter(s => !held.has(s))
      .map(s => ({ ...about(s), sold: did.some(x => x.symbol === s) })),
    cash_share: cash.share,
    allocation: overview.slices([
      ...rows.map(r => [r.symbol, r.value] as const),
      ['Cash', cash.value],
    ]),
    contributions: did.map(x => ({ name: known.get(x.symbol)?.name ?? '', ...x })),
    jumps: overview.jumps(events, closes),
    by_sector: overview.slices([
      ...rows.map(r => [cases.get(r.symbol)?.sector || 'Sector unknown', r.value] as const),
      ['Cash', cash.value],
    ]),
    by_currency: overview.slices([
      ...rows.map(r => [place(home, r.symbol).market.code, r.value] as const),
      [home.code, cash.value],
    ]),
    chart: drawn,
    track: overview.track(drawn, [...compared.keys()]).map(t => ({ ...t, irr: yearly[t.symbol] })),
    changelog: log,
  };
}

async function change({ id, body }: Asked) {
  const { b, home, today } = await find(id);
  const indexes = await indexesOf(home, maybeTexts(body, 'indexes'), b.indexes);
  await store.changeBasket(
    id,
    {
      name: text(body, 'name'),
      bio: text(body, 'bio'),
      note: text(body, 'note', ''),
      markets: knownMarkets(maybeTexts(body, 'markets') ?? []),
      indexes,
    },
    today
  );
  if (indexes?.some(x => !b.indexes.some(i => i.symbol === x.symbol))) await fetchNow(id, ''); // only the indexes
  return ok;
}

/** The words and what counts are kept in the changelog; the limits are not. */
async function saveStrategy({ id, body }: Asked) {
  const { today } = await find(id);
  const how = { ...(await store.strategy(id)) };
  how.text = text(body, 'text', how.text).trim();
  if (how.text.length > 5000) throw new Refused('text: 5000 characters at most');
  for (const k of COUNTS) {
    how[k] = maybeNumber(body, k) ?? how[k];
    if (![0, 1, 2, 3].includes(how[k])) throw new Refused(`${k}: 0, 1, 2 or 3`);
  }
  if (!COUNTS.some(k => how[k]))
    throw new Refused('At least one of value, quality, growth and trend has to count');
  const rules = await rulesOf(id);
  const limit = (
    k: 'stocks' | 'max_share' | 'max_sector' | 'min_cash',
    right: (x: number) => boolean,
    range: string
  ) => {
    rules[k] = maybeNumber(body, k) ?? rules[k];
    if (!right(rules[k])) throw new Refused(`A limit can't be right: ${k} is ${range}`);
  };
  limit('stocks', x => Number.isInteger(x) && x >= 1 && x <= 30, 'a whole number from 1 to 30');
  limit('max_share', x => x > 0 && x <= 100, 'over 0 and up to 100');
  limit('max_sector', x => x > 0 && x <= 100, 'over 0 and up to 100');
  limit('min_cash', x => x >= 0 && x < 100, 'from 0 to under 100');
  if (typeof body.part_shares === 'boolean') rules.part_shares = body.part_shares;
  await store.saveStrategy(id, how, rules, text(body, 'note', ''), today);
  return ok;
}

// --- assets and their prices

/** The asset is saved even when its script fails; the answer says so. */
async function addAsset({ id, body }: Asked) {
  const { b, today } = await find(id);
  const symbol = symbolOf(body);
  const there = await inBasket(b, symbol);
  if (there) throw new Refused(`${there} is already in this basket`);
  const script = typeof body.script === 'string' ? body.script : null;
  const asset = await stock(b, symbol, text(body, 'name', ''), script);
  await store.addAsset(id, asset, today);
  return { symbol: asset.symbol, ...(await fetchNow(id, asset.symbol)) };
}

async function changeAsset({ id, symbol, body }: Asked) {
  await find(id);
  const x = { name: text(body, 'name', ''), script: text(body, 'script', '') };
  const again = await store.changeAsset(id, symbol, x);
  return { symbol, ...(again ? await fetchNow(id, symbol) : { prices_error: '' }) };
}

/** At which prices and on which day to act, and how much of the basket it should get. */
async function setCase({ id, symbol, body }: Asked) {
  const { today } = await find(id);
  if (!(await store.assets(id)).has(symbol)) throw new Refused(`${symbol} is not in this basket`);
  const old = (await store.cases(id)).get(symbol) ?? null;
  const save = (c: ReturnType<typeof newCase>) => store.saveCases(id, new Map([[symbol, c]]));
  if (body.claude === true) {
    if (old) await save({ ...old, by: 'Claude' });
    return ok;
  }
  await save(
    setByUser(old, today, {
      buy_at: maybeNumber(body, 'buy_at'),
      sell_below: maybeNumber(body, 'sell_below'),
      sell_above: maybeNumber(body, 'sell_above'),
      review: maybeDay(body, 'review'),
      wrong_if: text(body, 'wrong_if', ''),
      share: maybeNumber(body, 'share'),
    })
  );
  return ok;
}

// --- events

async function trade({ id, body }: Asked) {
  const { b, today } = await find(id);
  const kind = text(body, 'kind');
  if (kind !== 'buy' && kind !== 'sell') throw new Refused('kind: buy or sell');
  const [day, typed, quantity] = [dayOf(body, 'day'), symbolOf(body), number(body, 'quantity')];
  const [price, total] = [maybeNumber(body, 'price'), maybeNumber(body, 'total')];
  const fees = number(body, 'fees', 0);
  if (fees < 0) throw new Refused('fees: 0 or more');
  if (total !== null && total <= 0) throw new Refused('total: more than 0');
  if ((total === null) === (price === null) || (total !== null && fees))
    throw new Refused('Give the price and the fees, or the total');
  const amount = total ?? quantity * price! + (kind === 'buy' ? fees : -fees);
  const note = text(body, 'note', '');
  if (kind === 'sell')
    return {
      id: await store.record(id, { kind, day, amount, symbol: typed, quantity, note }, today),
    };
  const there = await inBasket(b, typed);
  const fresh = there ? null : await stock(b, typed);
  const symbol = fresh?.symbol ?? there;
  const e = { day, symbol, quantity, amount, note };
  const event = await store.recordBuy(id, e, today, body.add_capital === true, fresh);
  await fetchNow(id, symbol);
  return { id: event };
}

async function money({ id, body }: Asked) {
  const { today } = await find(id);
  const first = !(await store.events(id)).length;
  const kind = text(body, 'kind');
  if (kind !== 'money_in' && kind !== 'money_out' && kind !== 'dividend' && kind !== 'split')
    throw new Refused('kind: money_in, money_out, dividend or split');
  const event = await store.record(
    id,
    {
      kind,
      day: dayOf(body, 'day'),
      amount: kind === 'split' ? 0 : number(body, 'amount', 0),
      symbol: kind === 'dividend' || kind === 'split' ? text(body, 'symbol', '') : '',
      quantity: kind === 'split' ? number(body, 'ratio', 0) : 0,
      note: text(body, 'note', ''),
    },
    today
  );
  if (first) await fetchNow(id, ''); // only the indexes
  return { id: event };
}

async function editEvent({ id, event, body }: Asked) {
  const { today } = await find(id);
  const x = {
    day: dayOf(body, 'day'),
    quantity: number(body, 'quantity', 0),
    amount: number(body, 'amount'),
    note: text(body, 'note', ''),
  };
  const symbol = await store.editEvent(id, event, x, today, body.add_capital === true);
  await fetchNow(id, symbol); // an earlier day may need earlier prices
  return ok;
}

// --- Claude

/** Claude's proposal from the bio. Nothing is saved. */
async function draftStrategy({ id }: Asked) {
  const { b } = await find(id);
  if (!b.bio) throw new Refused('This basket has no bio. Write what it is after first');
  const asked = advice.prompt(b.name, b.bio, words(await store.strategy(id)));
  return put<Strategy & { unclear: string }>(advice.QUESTION, claude.asker(), asked);
}

async function analyze({ id }: Asked) {
  const { b } = await find(id);
  if (!(await marketOf(b)).own.size)
    throw new Refused('Nothing is held or followed yet. Find stocks first');
  await jobs.start(id, 'analysis');
  return ok;
}

async function checkStock({ id, symbol }: Asked) {
  await find(id);
  if (!(await store.assets(id)).has(symbol)) throw new Refused(`${symbol} is not in this basket`);
  await jobs.start(id, 'check', symbol);
  return ok;
}

/** The basket's rules, what they can be made of, how far a scan is, and the last one that finished. */
async function showFinder({ id }: Asked) {
  const { home } = await find(id);
  return {
    rules: await rulesOf(id),
    fields: FIELDS,
    sectors: SECTORS,
    industries: Object.values(INDUSTRIES).flat().sort(),
    job: await jobs.show(id),
    scan: await finder.lastScan(id),
    added: [...(await store.assets(id)).keys()].map(s => marketSymbol(home, s)),
  };
}

/** `from_bio`: Claude sets the searches; or else the user's own is given. */
async function saveRules({ id, body }: Asked) {
  const { b } = await find(id);
  if (body.from_bio === true) {
    await finder.saveRules(b, null);
    return ok;
  }
  const given = body.filters ?? [];
  if (!Array.isArray(given)) throw new Refused('filters: a list is needed');
  const filters = (given as Body[]).map(f => ({
    field: text(f, 'field'),
    min: maybeNumber(f, 'min'),
    max: maybeNumber(f, 'max'),
    why: '',
  }));
  const [sectors, industries] = [maybeTexts(body, 'sectors'), maybeTexts(body, 'industries')];
  const own = { filters, sectors: sectors ?? [], industries: industries ?? [] };
  await finder.saveRules(b, angleOf(own));
  return ok;
}

async function startScan({ id }: Asked) {
  const { b } = await find(id);
  finder.check(b, await rulesOf(id));
  await jobs.start(id, 'scan');
  return ok;
}

/** Puts a stock of the last scan into the basket, ready for a buy. */
async function addFound({ id, symbol }: Asked) {
  const { b, home, today } = await find(id);
  const x = (await finder.lastScan(id))?.stocks.find(s => s.symbol === symbol);
  if (!x) throw new Refused(`${symbol} is not in the last scan`);
  const market = MARKETS[x.currency];
  const own = ownSymbol(home, market, symbolThere(market, symbol));
  const already = await inBasket(b, own);
  if (already) throw new Refused(`${already} is already in this basket`);
  const asset = await stock(b, own, x.name);
  await store.addAsset(id, asset, today);
  return { symbol: asset.symbol, ...(await fetchNow(id, asset.symbol)) };
}

// --- settings

/** A device that syncs without a runner doesn't look itself, so nothing is overdue there. */
const overdue = async () => (away() ? new Set<number>() : watch.late());

function phrase(body: Body): string {
  const typed = text(body, 'passphrase');
  if (!typed.trim()) throw new Refused('The sync needs a passphrase');
  return typed;
}

// --- all of them

const ROUTES: Record<string, Route> = {
  'GET /markets': () =>
    markets.map(m => ({
      code: m.code,
      market: m.market,
      indexes: Object.entries(m.indexes).map(([symbol, name]) => ({ symbol, name })),
    })),
  'GET /currencies': () =>
    currencies.map(c => {
      const [[symbol, name]] = Object.entries(c.indexes);
      return { code: c.code, label: c.label, markets: c.start_with, index: { symbol, name } };
    }),
  /** Scripts to start from, with the symbol filled in. The first line of each says what it is for. */
  'GET /templates': ({ query }) => {
    const home = currencyOf(query.get('currency') ?? '');
    const symbol = query.get('symbol');
    return Object.entries(TEMPLATES)
      .filter(([name]) => name !== 'nse' || home.code === 'INR')
      .map(([name, x]) => ({
        name,
        about: x.split('\n')[0].replace(/^\/\/ /, ''),
        script: symbol ? stockScript(home, name, symbol) : x,
      }))
      .sort((a, z) => Number(a.name !== FIRST_TEMPLATE) - Number(z.name !== FIRST_TEMPLATE));
  },
  'GET /stocks': ({ query }) =>
    stocks.search(
      currencyOf(query.get('currency') ?? ''),
      query.get('q') ?? '',
      (query.get('markets') ?? '').split(',').filter(Boolean)
    ),
  /** For Claude Code: no page asks it. */
  'GET /figures': ({ query }) =>
    figures(currencyOf(query.get('currency') ?? ''), query.get('symbol') ?? ''),
  'POST /scripts/try': ({ body }) =>
    tryScript(text(body, 'script'), currencyOf(text(body, 'currency'))),

  'GET /baskets': async () =>
    Promise.all((await store.baskets()).map(b => head(b, todayIn(MARKETS[b.currency])))),
  /** Every basket over time, against what it is compared with. */
  'GET /dashboard': async () => {
    const missed = await overdue();
    return Promise.all(
      (await store.baskets()).map(async b => {
        const today = todayIn(MARKETS[b.currency]);
        const [events, closes, indexes] = await Promise.all([
          store.events(b.id),
          store.prices(b.id),
          indexPrices(b),
        ]);
        const chart = overview.chart(events, closes, indexes, today);
        return {
          ...(await head(b, today)),
          chart,
          late: missed.has(b.id),
        };
      })
    );
  },
  'POST /baskets': async ({ body }) => {
    const home = currencyOf(text(body, 'currency'));
    const chosen = knownMarkets(maybeTexts(body, 'markets') ?? []);
    const x = {
      name: text(body, 'name'),
      currency: home.code,
      bio: text(body, 'bio', ''),
      markets: chosen,
      indexes: await indexesOf(home, maybeTexts(body, 'indexes')),
    };
    return { id: await store.createBasket(x, todayIn(home)) };
  },
  'GET /baskets/:id': show,
  'POST /baskets/:id': change,
  'DELETE /baskets/:id': async ({ id }) => {
    await find(id);
    await store.deleteBasket(id);
    return ok;
  },
  'POST /baskets/:id/strategy': saveStrategy,
  'POST /baskets/:id/strategy/draft': draftStrategy,

  'POST /baskets/:id/assets': addAsset,
  'POST /baskets/:id/assets/:symbol': changeAsset,
  'DELETE /baskets/:id/assets/:symbol': async ({ id, symbol }) => {
    await find(id);
    await store.deleteAsset(id, symbol);
    return ok;
  },
  'POST /baskets/:id/assets/:symbol/case': setCase,
  'POST /baskets/:id/assets/:symbol/check': checkStock,
  'GET /baskets/:id/assets/:symbol/company': async ({ id, symbol }) =>
    finder.company((await find(id)).b, symbol),
  'GET /baskets/:id/assets/:symbol/chart': async ({ id, symbol }) => {
    const { today } = await find(id);
    return overview.stockChart(await store.events(id), await store.prices(id), symbol, today);
  },
  'GET /baskets/:id/assets/:symbol/prices': async ({ id, symbol }) => {
    await find(id);
    return [...((await store.prices(id)).get(symbol) ?? [])]
      .map(([day, price]) => ({ day, price }))
      .sort((a, z) => (a.day < z.day ? 1 : -1));
  },
  'POST /baskets/:id/assets/:symbol/prices': async ({ id, symbol, body }) => {
    const { today } = await find(id);
    const found = readUpload(text(body, 'text'));
    await store.uploadPrices(id, symbol, found, today);
    return { days: found.size };
  },
  /** Replaces all that the script gave before, for a script that was wrong. Uploaded prices stay. */
  'POST /baskets/:id/assets/:symbol/fetch-again': async ({ id, symbol }) => {
    await find(id);
    return fetchNow(id, symbol, true);
  },

  'POST /baskets/:id/trades': trade,
  'POST /baskets/:id/money': money,
  'POST /baskets/:id/events/:event': editEvent,
  'DELETE /baskets/:id/events/:event': async ({ id, event }) => {
    const { today } = await find(id);
    await store.deleteEvent(id, event, today);
    return ok;
  },

  'POST /baskets/:id/analyze': analyze,
  /** Of what is held. */
  'POST /baskets/:id/news': async ({ id }) => {
    await find(id);
    await jobs.start(id, 'news');
    return ok;
  },
  /** How far Claude is with a scan or a check, or why the last one failed. */
  'GET /baskets/:id/job': ({ id }) => jobs.show(id),
  'GET /baskets/:id/find': showFinder,
  'POST /baskets/:id/find/rules': saveRules,
  'POST /baskets/:id/find/scan': startScan,
  'POST /baskets/:id/find/add/:symbol': addFound,

  'GET /logs': ({ query }) =>
    logs.show({
      source: query.get('source') ?? '',
      problems: query.get('problems') === 'true',
      q: query.get('q') ?? '',
    }),
  'GET /logs/:id': ({ id }) => logs.row(id),
  'POST /logs/clear': logs.clear,

  'GET /settings': async () => ({
    settings: await claude.settings(),
    models: claude.MODELS,
    backup: await backup.state(),
    runner: codeState(),
    away: away(),
    claude_code: bridge.state(),
  }),
  'POST /settings': async ({ body }) => {
    await claude.saveSettings({
      command: text(body, 'command'),
      model: text(body, 'model'),
      effort: text(body, 'effort'),
    });
    return ok;
  },
  'POST /settings/try-claude': claude.attempt,
  'POST /terminal': async () => {
    await claude.openTerminal();
    return ok;
  },
  /** The code from mcp/.token, or '' to turn it off. */
  'POST /claude-code': ({ body }) => {
    bridge.save(text(body, 'code'));
    return ok;
  },
  /** From the file `code` of the runner, or '' to take it out. */
  'POST /runner-code': async ({ body }) => {
    await saveCode(text(body, 'code'));
    return ok;
  },
  'GET /backup/state': async () => ({
    ...(await backup.state()),
    runner: codeState(),
    away: away(),
  }),
  'GET /backup': async () => ({ at: (await backup.last())?.at ?? null }),
  'POST /backup': async () => {
    await backup.save();
    return ok;
  },
  'POST /backup/restore': async ({ body }) => {
    await backup.restore(text(body, 'at'));
    return ok;
  },
  /** To download. */
  'GET /backup/file': backup.make,
  'POST /backup/file': async ({ body }) => {
    await backup.restoreFile(body.file, body.anyway === true);
    return ok;
  },

  'GET /sync': syncState,
  'POST /sync/setup': async ({ body }) => {
    if ((await backup.state()).empty)
      throw new Refused(
        'There are no baskets here. Turn sync on first on the device that has them'
      );
    await sync.setup(phrase(body));
    return ok;
  },
  'POST /sync/link': async ({ body }) => {
    const [key, passphrase] = [text(body, 'key').trim(), phrase(body)];
    await backup.saveBeforeReplacing(body.anyway === true);
    await sync.link(key, passphrase).catch((e: Error) => {
      if (e.name === 'OperationError') throw new Refused('The passphrase is not the right one');
      if (e instanceof SyncApiError && e.status === 404) throw new Refused('There is no such key');
      throw e;
    });
    return ok;
  },
  'POST /sync/unlink': async () => {
    await sync.unlink();
    return ok;
  },
  'POST /sync/resolve': async ({ body }) => {
    const keep = text(body, 'keep');
    if (keep !== 'keep-local' && keep !== 'take-remote')
      throw new Refused('keep: keep-local or take-remote');
    if (keep === 'take-remote') await backup.saveBeforeReplacing(body.anyway === true);
    await sync.resolve(keep);
    return ok;
  },
};

const TABLE = Object.entries(ROUTES).map(([route, run]) => {
  const [method, path] = route.split(' ');
  return { method, parts: path.split('/'), run };
});

/** An error for the page: `missing` is the capital that a buy lacks, `unsaved` that the user may go on without a backup. */
export class Failed extends Error {
  constructor(
    message: string,
    readonly missing?: number,
    readonly unsaved = false
  ) {
    super(message);
  }
}

/** They get a code or passphrase, which is not for the logs. */
const SECRET = ['/runner-code', '/claude-code', '/sync/setup', '/sync/link'];
const LARGE = ['/backup/file'];

/** `by`: who asked, for the logs. */
export async function answer<T>(
  method: string,
  path: string,
  body?: unknown,
  by: logs.Source = 'UI'
): Promise<T> {
  const [address, query = ''] = path.split('?');
  const asked = address.split('/');
  const route = TABLE.find(
    r =>
      r.method === method &&
      r.parts.length === asked.length &&
      r.parts.every((p, i) => p.startsWith(':') || p === asked[i])
  );
  if (!route) throw new Failed(`There is no ${method} ${address}`);
  const at = (name: string) => decodeURIComponent(asked[route.parts.indexOf(name)] ?? '');
  const quiet = method === 'GET' || address === '/logs/clear';
  const start = performance.now();
  /** The pages read again every minute: only what failed or changed something is worth a row. */
  const log = (level: 'INFO' | 'WARNING' | 'ERROR', said: string, response?: unknown) =>
    logs.note(by, `${method} ${address}: ${said}`, {
      level,
      ms: performance.now() - start,
      request: [...SECRET, ...LARGE].includes(address) ? undefined : body,
      response,
    });
  try {
    const out = await route.run({
      id: Number(at(':id')),
      event: Number(at(':event')),
      symbol: at(':symbol'),
      body: (body ?? {}) as Body,
      query: new URLSearchParams(query),
    });
    if (!quiet) log('INFO', 'done', out);
    return out as T;
  } catch (e) {
    const { message, stack } = e as Error;
    if (!isExpected(e)) log('ERROR', message, stack);
    else if (!quiet) log('WARNING', message);
    // eslint-disable-next-line no-restricted-properties -- a number for the page, to the cent
    const missing = e instanceof Short ? Number(e.missing.toFixed(2)) : undefined;
    throw new Failed(message, missing, e instanceof backup.Unsaved);
  }
}
