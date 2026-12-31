/** Scans, analyses, checks and news to their end, on a made-up market. Never the network, never Claude. */
import 'fake-indexeddb/auto';
import { beforeEach, expect, test, vi } from 'vitest';
import * as belongs from '../advisor/belongs';
import * as comparison from '../advisor/comparison';
import * as holding from '../advisor/holding';
import * as ideas from '../advisor/ideas';
import * as news from '../advisor/news';
import * as opinion from '../advisor/opinion';
import * as rules from '../advisor/rules';
import { newCase } from '../business/case';
import { addDays } from '../business/days';
import { asked as askedClaude } from './claude';
import { db } from './db';
import * as finder from './finder';
import * as jobs from './jobs';
import { MARKETS, todayIn } from './markets';
import { madeUp } from './madeUp';
import { NoAnswer, runner } from './net';
import * as store from './store';

vi.mock('./net', async original => ({ ...(await original<object>()), runner: vi.fn() }));
vi.mock('./yahooCalls', async () => {
  const { runner } = await import('./net');
  return { yahoo: (x: object) => runner('/yahoo', x) };
});

const today = todayIn(MARKETS.INR);
const soon = addDays(today, 40);
const levels = {
  buy_at: null as number | null,
  sell_below: 8,
  sell_above: null,
  review: soon,
  wrong_if: 'It loses orders',
  levels_why: 'The low of the year',
};
const said = { news: [], sources: [], summary: 'Fine', ...levels };
const stands = { ...said, verdict: 'stands' };
const fits = { ...said, for_it: [], against_it: [], price_view: 'fair', verdict: 'fits' };
type Answer = object | ((prompt: string) => object);
/** Of the basket, by symbol without .NS; 10% for any other. */
const shares =
  (of: Record<string, number> = {}) =>
  (prompt: string) => ({
    summary: 'All alike',
    overlaps: [],
    weaker: [],
    shares: [...prompt.matchAll(/^\{"symbol":"(.*?)\.NS"/gm)].map(([, s]) => ({
      symbol: `${s}.NS`,
      share: of[s] ?? 10,
      why: 'Good',
    })),
  });
let claude: Record<string, Answer>;
/** What it was asked: the question and the prompt. */
let asked: [string, string][];
const kindOf = new Map(
  Object.entries({ belongs, comparison, holding, ideas, news, opinion, rules }).map(([k, q]) => [
    q.QUESTION.system,
    k,
  ])
);

/** Prices that rise by the same amount on two days of three. */
function chart(symbol: string) {
  const now = Math.floor(Date.now() / 1000);
  const n = 500;
  const beat = 2 + (symbol.charCodeAt(0) % 5);
  let price = 100;
  const closes = Array.from({ length: n }, (_, i) => (price *= i % beat ? 1.004 : 0.997));
  const scale = 10 / price;
  const result = {
    meta: { exchangeTimezoneName: 'Asia/Kolkata' },
    timestamp: closes.map((_, i) => now - (n - 1 - i) * 86_400),
    indicators: { quote: [{ close: closes.map(x => x * scale), volume: closes.map(() => 1e9) }] },
  };
  return { chart: { result: [result] } };
}
const returns: Record<string, number> = { 'A.NS': 0.3, 'B.NS': 0.2, 'HELD.NS': 0.1 };

/** What a search finds. */
let listed: string[];
let open: boolean;
/** With no lock of an earlier page. */
function openPage() {
  const locks = new Set<string>();
  vi.stubGlobal('navigator', {
    locks: {
      request: async (
        name: string,
        options: unknown,
        work = options as (x: unknown) => unknown
      ) => {
        if (work !== options && locks.has(name)) return work(null);
        locks.add(name);
        try {
          return await work({ name });
        } finally {
          locks.delete(name);
        }
      },
    },
  });
  open = true;
}

beforeEach(async () => {
  openPage();
  askedClaude.length = 0;
  vi.stubGlobal('location', { origin: 'http://127.0.0.1:8770' });
  asked = [];
  listed = ['A.NS', 'B.NS'];
  claude = {
    belongs: { out: [] },
    ideas: { ideas: [] },
    opinion: fits,
    holding: stands,
    comparison: shares(),
  };
  const yahoo = (given: object) => {
    const x = given as Record<string, string & string[]>;
    if (x.call === 'chart') return chart(x.symbol);
    if (x.call === 'quote')
      return {
        quoteResponse: {
          result: x.symbols
            .filter(s => returns[s])
            .map(symbol => ({ symbol, longName: symbol, currency: 'INR', trailingPE: 20 })),
        },
      };
    if (x.call === 'summary') {
      const financialData = {
        currentPrice: 10,
        returnOnEquity: returns[x.symbol],
        operatingMargins: 0.1,
        revenueGrowth: 0.1,
      };
      const defaultKeyStatistics = { priceToBook: 2, enterpriseToEbitda: 10 };
      const assetProfile = { sector: x.symbol };
      const result = [{ financialData, defaultKeyStatistics, assetProfile }];
      return { quoteSummary: { result } };
    }
    if (x.call === 'screen') {
      const quotes = listed.map(symbol => ({ symbol, longName: symbol[0] }));
      return { finance: { result: [{ total: listed.length, quotes }] } };
    }
    throw new NoAnswer(`Not made up: ${x.call}`);
  };
  const said = async (system: string, prompt: string) => {
    const kind = kindOf.get(system)!;
    asked.push([kind, prompt]);
    const its = claude[kind];
    return typeof its === 'function' ? (its as (prompt: string) => object)(prompt) : its;
  };
  const made = madeUp({ claude: said, yahoo, script: () => ({ ok: { prices: { [today]: 10 } } }) });
  vi.mocked(runner).mockImplementation((async (path, body) =>
    open ? made(path, body) : new Promise(() => undefined)) as typeof runner);

  await db.delete();
  await db.open();
  const about = { name: 'Exporters', currency: 'INR', bio: 'Win export orders' };
  await store.createBasket({ ...about, markets: [], indexes: [] }, today);
  const stock = { symbol: 'HELD', name: '', kind: 'Stock', script: '' };
  await store.addAsset(1, stock, today);
  const buy = { day: today, symbol: 'HELD', quantity: 10, amount: 1234, note: 'New orders' };
  await store.recordBuy(1, buy, today, true, null);
  const cash = {
    day: today,
    kind: 'money_in' as const,
    amount: 4321,
    symbol: '',
    quantity: 0,
    note: '',
  };
  await store.record(1, cash, today);
  await store.uploadPrices(1, 'HELD', new Map([[today, 10]]), today);
  const own = { field: 'pe', min: null, max: 30, why: '' };
  const angle = { name: 'Your filters', why: '', filters: [own], sectors: [], industries: [] };
  await finder.saveRules((await store.basket(1))!, angle);
});

async function ended() {
  await vi.waitFor(async () => expect((await jobs.show(1)).running).toBe(false), {
    timeout: 4000,
    interval: 5,
  });
  await new Promise(resolve => setTimeout(resolve, 5)); // its lock
  return (await jobs.show(1)).error;
}
async function go(...what: [Parameters<typeof jobs.start>[1], string?]) {
  asked = [];
  await jobs.start(1, ...what);
  return ended();
}
const caseOf = async (symbol: string) => (await store.cases(1)).get(symbol)!;
const inBasket = async () => [...(await store.assets(1)).keys()].sort();
const setByUser = async () => {
  const mine = newCase(today, { ...(await caseOf('HELD')), sell_below: 5, by: 'you' });
  await store.saveCases(1, new Map([['HELD', mine]]));
};

test('a scan sets a case for each and follows its picks, and a later one takes out what it no longer picks', async () => {
  claude.opinion = (prompt: string) =>
    prompt.startsWith('A.NS')
      ? { ...fits, verdict: 'skip', summary: 'Fraud' }
      : { ...fits, buy_at: 9, sell_below: 9.5 };
  claude.comparison = shares({ B: 12 });
  expect(await go('scan')).toBe('');
  expect(await inBasket()).toEqual(['B', 'HELD']);
  const b = await caseOf('B');
  expect(b).toMatchObject({
    verdict: 'fits',
    share: 12,
    buy_at: 9,
    sell_below: null,
    review: soon,
  });
  expect([b.found, b.left_out[0]]).toEqual([true, expect.stringContaining('9.5 was not under 9')]);
  const scan = (await finder.lastScan(1))!;
  expect(scan.stocks.find(x => x.symbol === 'A.NS')!.why_not).toBe('Claude: Fraud');
  expect(scan.volatility).toEqual({ now: expect.any(Number), after: expect.any(Number) });
  // names, scores and the user's own reason reach Claude, and no amount does
  expect(asked.some(([kind, p]) => kind === 'holding' && p.includes('New orders'))).toBe(true);
  for (const [, p] of asked)
    expect(p).not.toMatch(/1234|4321|"quantity"|"cash"|"amount"|share_now/);

  claude.opinion = fits;
  claude.comparison = shares({ B: 0 });
  await go('scan');
  expect(await inBasket()).toEqual(['A', 'HELD']);
});

test('closed halfway, a scan goes on and asks nothing twice', async () => {
  for (const closing of ['belongs', 'opinion', 'comparison']) {
    const inTime = claude[closing];
    claude[closing] = (prompt: string) => {
      open = false; // this answer still comes, and then nothing
      return typeof inTime === 'function' ? (inTime as (p: string) => object)(prompt) : inTime;
    };
    asked = [];
    await jobs.start(1, 'scan');
    await vi.waitFor(() => expect(open).toBe(false));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect((await jobs.show(1)).running, closing).toBe(true);
    // another page
    claude[closing] = inTime;
    openPage();
    await jobs.goOn();
    expect(await ended(), closing).toBe('');
    const prompts = asked.map(([, p]) => p);
    expect(new Set(prompts).size, closing).toBe(prompts.length);
  }
  expect(await inBasket()).toEqual(['A', 'B', 'HELD']);
  expect(await db.answers.count()).toBe(0);
});

test('what Claude names is looked up, scored and checked like any other, and a guess is left out', async () => {
  const idea = { market: 'INR', why: 'Won orders', source: 'https://a.b' };
  claude.ideas = {
    ideas: [
      { ...idea, name: 'B', symbol: 'B' },
      { ...idea, name: 'D', symbol: 'D' },
      { ...idea, name: 'HELD.NS', symbol: 'HELD' },
      { ...idea, name: 'Made up', symbol: 'A' }, // the symbol of another company
      { ...idea, name: 'X', symbol: 'X', market: 'USD' },
      { ...idea, name: 'E', symbol: 'E', source: 'I remember it' },
    ],
  };
  returns['D.NS'] = 0.25;
  // the searches find A and B, the list of the market has more
  const all = ['A.NS', 'B.NS', 'D.NS', 'HELD.NS'].map(s => ({ symbol: s, name: s[0] }));
  all[3].name = 'HELD.NS';
  await db.lists.put({ code: 'INR', at: Date.now(), rows: all });
  expect(await go('scan')).toBe('');
  const scan = (await finder.lastScan(1))! as unknown as {
    ideas: { name: string; left_out: string }[];
    stocks: { symbol: string; angles: string[] }[];
  };
  expect(scan.ideas.map(x => [x.name, x.left_out])).toEqual([
    ['B', ''],
    ['D', ''],
    ['HELD.NS', 'It is in the basket already'],
    ['Made up', 'There is no such stock in India, NSE'],
    ['X', 'It is in none of the markets of this basket'],
  ]);
  const found = (s: string) => scan.stocks.find(x => x.symbol === s)?.angles;
  expect(found('B.NS')).toEqual(['Your filters', "Claude's idea"]);
  expect(found('D.NS')).toEqual(["Claude's idea"]);
  expect(await inBasket()).toEqual(['A', 'B', 'D', 'HELD']);
  // neither the check nor the comparison knows whose idea it was
  const later = asked.filter(([kind]) => kind === 'opinion' || kind === 'comparison');
  for (const [, p] of later) expect(p).not.toMatch(/Claude's idea|Won orders/);
  // no idea is no failure of the scan
  claude.ideas = new Error('limit reached');
  expect(await go('scan')).toBe('');
  expect(await finder.lastScan(1)).toMatchObject({ ideas: [], ideas_error: 'limit reached' });
});

test('each answer is shown as it comes', async () => {
  let open = () => {};
  const wait = new Promise<void>(resolve => (open = resolve));
  claude.opinion = (async (prompt: string) => {
    if (prompt.startsWith('B.NS')) await wait;
    return fits;
  }) as (prompt: string) => object;
  await jobs.start(1, 'scan');
  await vi.waitFor(async () => {
    const { checks } = await jobs.show(1);
    expect(Object.fromEntries(checks.map(x => [x.symbol, x.verdict]))).toEqual({
      HELD: 'stands',
      'A.NS': 'fits',
      'B.NS': '',
    });
  });
  open();
  expect(await ended()).toBe('');
  expect((await jobs.show(1)).checks).toEqual([]);
});

test('what is said of all is told at each stock, also from a comparison of an earlier version', () => {
  const x = {
    summary: '',
    version: 3,
    shares: [{ symbol: 'A', share: 5, why: '', adds: 'The only bank' }],
    overlaps: [{ symbols: ['A', 'B'], why: 'Rates' }],
    weaker: [{ held: 'A', new: 'C', why: 'No debt' }],
  };
  expect(comparison.ofOne(x, 'A')).toEqual({
    adds: 'The only bank',
    same_risk: [{ symbols: ['B'], why: 'Rates' }],
    stronger: [{ symbol: 'C', why: 'No debt' }],
  });
  const old = { ...x, overlaps: ['A and B'], shares: [] } as unknown as comparison.Answer;
  expect(comparison.ofOne(old, 'B')).toEqual({ adds: '', same_risk: [], stronger: [] });
  const none = { ...x, overlaps: [{ symbols: ['A', 'MADEUP'], why: '' }] };
  expect(comparison.usable(none, new Set(['A']), new Set()).overlaps).toEqual([]);
});

test('a job that is saved is not done again, and one of long ago is not taken up', async () => {
  await go('scan');
  const scans = await db.scans.count();
  await db.jobs.update(1, { running: true });
  await jobs.goOn();
  expect([await ended(), await db.scans.count()]).toEqual(['', scans]);
  await db.jobs.update(1, { running: true, saved: false, began: Date.now() - 86_400_000 });
  await jobs.goOn();
  expect(await ended()).toContain('Start it again');
  expect(await db.scans.count()).toBe(scans);
});

test("the user's own prices win, also those set while Claude works", async () => {
  for (const what of ['scan', 'analysis', 'check', 'news'] as const) {
    await store.saveCases(1, new Map([['HELD', newCase(today, { sell_below: 7 })]]));
    let first = true;
    const meanwhile = (verdict: string) => async () => {
      if (first) await setByUser();
      first = false;
      return { ...stands, verdict };
    };
    claude.holding = meanwhile('stands');
    claude.news = meanwhile('broken');
    expect(await go(what, 'HELD'), what).toBe('');
    expect(await caseOf('HELD'), what).toMatchObject({ sell_below: 5, by: 'you' });
  }
});

test('Claude out of reach changes nothing', async () => {
  await go('scan');
  await go('analysis');
  const all = async () => [
    await inBasket(),
    [...(await store.cases(1))],
    await finder.onTheWhole(1),
  ];
  const before = await all();
  const limit = new Error('limit reached');
  claude = { belongs: limit, opinion: limit, holding: limit, comparison: limit };
  for (const what of ['scan', 'analysis'] as const) {
    expect(await go(what)).toContain('limit reached');
    expect(await all()).toEqual(before);
  }
  // checked, and not compared: what was said of the whole stays
  claude = { ...claude, holding: { ...stands, summary: 'New' }, opinion: fits };
  expect(await go('analysis')).toContain('not compared. limit reached');
  expect((await caseOf('HELD')).summary).toBe('New');
  expect(await finder.onTheWhole(1)).toEqual(before[2]);
});

test('a source out of reach is no result', async () => {
  const usual = vi.mocked(runner).getMockImplementation()!;
  vi.mocked(runner).mockImplementation(async (path, body) => {
    if ((body as { call?: string })?.call === 'quote')
      throw new NoAnswer('Yahoo answered 429', 502);
    return usual(path, body);
  });
  expect(await go('scan')).toContain('There is data for only 0 of 3 companies');
  expect(await db.scans.count()).toBe(0);
});

test('a figure that the source stopped giving is told, and a score that is gone stops the scan', async () => {
  listed = ['C', 'D', 'E', 'F', 'G', 'H'].map(s => `${s}.NS`);
  for (const s of listed) returns[s] = 0.2;
  expect(await go('scan')).toBe('');
  const first = (await finder.lastScan(1))!;
  expect(first.missing).toEqual([]);
  const usual = vi.mocked(runner).getMockImplementation()!;
  let without: string[] = [];
  vi.mocked(runner).mockImplementation(async (path, body) => {
    const out = await usual(path, body);
    if ((body as { call?: string })?.call !== 'summary') return out;
    const [parts] = (out as { quoteSummary: { result: Record<string, object>[] } }).quoteSummary
      .result;
    for (const part of Object.values(parts))
      for (const k of without) delete (part as Record<string, unknown>)[k];
    return out;
  });
  without = ['enterpriseToEbitda'];
  // told again by the next one: it is compared with the last scan that lacked nothing
  for (let i = 0; i < 2; i++) {
    expect(await go('scan')).toBe('');
    expect((await finder.lastScan(1))!.missing).toEqual([
      'India, NSE: Yahoo no longer gives EV to EBITDA for most companies',
    ]);
  }
  const [stocks, scans] = [await inBasket(), await db.scans.count()];
  without = ['returnOnEquity', 'operatingMargins'];
  expect(await go('scan')).toContain('A scan needs quality score, so nothing was changed');
  expect([await inBasket(), await db.scans.count()]).toEqual([stocks, scans]);
  without = [];
  expect(await go('scan')).toBe('');
  expect((await finder.lastScan(1))!.missing).toEqual([]);
});

test('news changes the verdict and never the prices', async () => {
  await store.saveCases(1, new Map([['HELD', newCase(today, { sell_below: 7, share: 9 })]]));
  claude.news = { news: ['Lost it'], sources: ['https://a.b'], verdict: 'broken', summary: 'Gone' };
  expect(await go('news')).toBe('');
  expect(await caseOf('HELD')).toMatchObject({ verdict: 'broken', sell_below: 7, share: 9 });
  expect((await store.alerts(1)).map(a => [a.symbol, a.verdict])).toContainEqual(['HELD', 'sell']);
  claude.news = new Error('limit reached');
  expect(await go('news')).toContain('HELD could not be read. limit reached');
  expect((await store.news(1)).get('HELD')).toMatchObject({ error: 'limit reached' });
});

test('a failed comparison or check leaves what was known', async () => {
  claude.comparison = shares({ HELD: 2 });
  await go('scan');
  claude.comparison = claude.holding = new Error('limit reached');
  expect(await go('scan')).toBe('');
  const scan = (await finder.lastScan(1))!;
  expect([scan.comparison, scan.comparison_error]).toEqual([null, 'limit reached']);
  const kept = { verdict: 'stands', share: 2, sell_below: 8, error: 'limit reached' };
  expect(await caseOf('HELD')).toMatchObject(kept);
});

test('one stock is checked alone and keeps its share', async () => {
  claude.comparison = shares({ HELD: 7 });
  await go('scan');
  claude.holding = { ...stands, verdict: 'broken', sources: ['https://a.b'] };
  expect(await go('check', 'HELD')).toBe('');
  expect(asked.map(([kind]) => kind)).toEqual(['holding']);
  expect(await caseOf('HELD')).toMatchObject({ verdict: 'broken', share: 7 });
});

test('an analysis changes the cases and not the stocks', async () => {
  await go('scan');
  const [stocks, scan] = [await inBasket(), await finder.lastScan(1)];
  claude.comparison = shares({ A: 0, HELD: 9 });
  claude.holding = { ...stands, summary: 'Still fine' };
  expect(await go('analysis')).toBe('');
  expect(asked.map(([kind]) => kind)).not.toContain('belongs');
  expect([await inBasket(), await finder.lastScan(1)]).toEqual([stocks, scan]);
  expect((await caseOf('A')).share).toBe(0);
  expect(await caseOf('HELD')).toMatchObject({ summary: 'Still fine', share: 9 });
});

test('what the bio does not ask for is not picked, and what is held stays', async () => {
  const out = [
    { symbol: 'A.NS', why: 'a bank' },
    { symbol: 'HELD.NS', why: 'x' },
    { symbol: 'MADEUP', why: '' },
  ];
  claude.belongs = { out };
  await go('scan');
  const scan = (await finder.lastScan(1))!;
  expect(scan.stocks.find(x => x.symbol === 'A.NS')!.why_not).toBe('Not for this basket: a bank');
  expect(asked.some(([kind, p]) => kind === 'opinion' && p.startsWith('A.NS'))).toBe(false);
  expect(await inBasket()).toEqual(['B', 'HELD']);
});

test('searches from the bio are widened when too few pass, and kept for the same bio', async () => {
  const pe = { field: 'pe', min: null, max: 25, why: '' };
  const wrong = { name: 'wrong', why: '', filters: [{ ...pe, field: 'exports' }] };
  const none = { sectors: [], industries: [] };
  const good = { name: 'cheap', why: '', filters: [pe], ...none };
  const said = [[{ ...wrong, ...none }], [good]];
  claude.rules = () => ({ angles: said.shift() ?? [good], not_covered: ['export orders'] });
  await finder.saveRules((await store.basket(1))!, null);
  expect(await go('scan')).toBe('');
  const questions = () => asked.filter(([kind]) => kind === 'rules').map(([, p]) => p);
  expect(questions()).toHaveLength(3); // 2 companies are always too few
  expect(questions()[0]).toContain('(HELD)');
  expect(questions()[2]).toContain('No such filter: exports');
  expect(questions()[2]).toContain('only 2 companies pass');
  for (const p of questions()) expect(p).not.toMatch(/1234|4321/);
  await go('scan');
  expect(questions()).toEqual([]);
  await store.changeBasket(
    1,
    { name: 'E', bio: 'Win defence orders', note: 'x', markets: [], indexes: null },
    today
  );
  await go('scan');
  expect(questions()).toHaveLength(3);
});

test('a price from another market is set in its money and kept in that of the basket', async () => {
  const usual = vi.mocked(runner).getMockImplementation()!;
  vi.mocked(runner).mockImplementation(async (path, body) => {
    const x = (body ?? {}) as { call?: string; symbol?: string; symbols?: string[] };
    const rate = [80, 80];
    if (x.call === 'chart' && x.symbol === 'USDINR=X') {
      const now = Math.floor(Date.now() / 1000);
      const meta = { exchangeTimezoneName: 'Europe/London' };
      const timestamp = [now - 86_400, now];
      return { chart: { result: [{ meta, timestamp, indicators: { quote: [{ close: rate }] } }] } };
    }
    const out = (await usual(path, body)) as { quoteResponse?: { result: { currency: string }[] } };
    if (x.call === 'quote' && x.symbols!.includes('WORLD'))
      out.quoteResponse!.result = [
        { symbol: 'WORLD', longName: 'World', currency: 'USD', trailingPE: 20 } as {
          currency: string;
        },
      ];
    return out;
  });
  const stock = { symbol: 'WORLD.US', name: 'World', kind: 'Stock', script: '' };
  await store.addAsset(1, stock, today);
  expect(await go('check', 'WORLD.US')).toBe('');
  const c = await caseOf('WORLD.US');
  expect(c.currency).toBe('USD');
  expect(c.sell_below).toBeCloseTo(8 * 80);
});

test('the same company under two names, and an equal part for each search', () => {
  const same = [
    ['Apple Inc.', 'Apple'],
    ['ASML Holding N.V.', 'ASML HOLDING NV'],
    ['Alphabet Inc. Class A', 'The Alphabet Inc'],
  ];
  for (const [a, b] of same) expect(finder.plain(a)).toBe(finder.plain(b));
  expect(finder.plain('Public Company')).toBe('public company');
  expect(finder.shareOut([['a', 'b', 'c', 'd'], ['b', 'x'], []], 5)).toEqual([...'abcxd']);
  expect(
    finder.shareOut(
      [
        ['a', 'b', 'c'],
        ['x', 'y', 'z'],
      ],
      3
    )
  ).toEqual(['a', 'x', 'b']);
});

test('the searches keep the mark that they got when the app was in Python', async () => {
  const held = ['Shell plc (SHEL)', 'Tesco (TSCO)'];
  expect(await finder.mark('Win “export” – orders', 'Cheap', ['GBP', 'USD'], held)).toBe(
    '20a6568311458868'
  );
});
