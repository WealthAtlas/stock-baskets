// The other half of ops/compare.py: asks src/business what Python was asked, and compares.
/* global structuredClone */
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
  logLevel: 'error',
});
const [alerts, cases, changes, overview, plan, ranking, today, upload] = await Promise.all(
  ['alerts', 'case', 'changes', 'overview', 'plan', 'ranking', 'today', 'upload'].map(x =>
    vite.ssrLoadModule(`/src/business/${x}.ts`)
  )
);

const map = x => new Map(Object.entries(x));
const closes = x => new Map(Object.entries(x).map(([s, prices]) => [s, map(prices)]));
/** As JSON would give it: Python wrote its answer so. */
const plain = x =>
  x instanceof Map
    ? Object.fromEntries([...x].map(([k, v]) => [k, plain(v)]))
    : Array.isArray(x)
      ? x.map(plain)
      : x && typeof x === 'object'
        ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plain(v)]))
        : (x ?? null);

const ofBasket = f => g => f(g.events, closes(g.closes), g.today);

function scan(g) {
  const found = g.found.map(c => ({ ...c, closes: map(c.closes) }));
  const moves = new Map(found.map(c => [c.symbol, ranking.returns(c.closes)]));
  const held = map(g.held);
  const peers = ranking.score(found.slice(0, 5), new Set(), new Set());
  const rows = ranking.score(
    found.slice(5),
    new Set(held.keys()),
    new Set(g.own),
    g.weights,
    peers
  );
  for (const r of rows) r.angles = g.angles[r.symbol];
  const fits = { held, stocks: g.stocks };
  const against = map(g.against);
  const short = ranking.shortlist(rows, fits, moves, g.most, against).map(r => r.symbol);
  const first = structuredClone(rows);
  const free = rows.filter(r => !r.held);
  const picks = ranking.pick(free, fits, moves, against).map(r => r.symbol);
  return {
    short,
    first,
    picks,
    rows,
    medians: ranking.sectorMedians(rows.map(r => r.measures)),
    usual: ranking.usual(found, ['pe', 'roe']),
    levels: found.map(ranking.priceLevels),
    volatility: plan.basketVolatility(new Map(picks.map(s => [s, 0.2])), moves),
  };
}

const ASK = {
  check: g => changes.check(g.events, g.today),
  missingCash: g => changes.missingCash(g.events, g.buy),
  summary: g => overview.summary(g.events, closes(g.closes), closes(g.indexes), g.today),
  chart: g => overview.chart(g.events, closes(g.closes), closes(g.indexes), g.today),
  assets: g => {
    const x = ofBasket(overview.assets)(g);
    return [x.rows, x.cash];
  },
  moneyLines: ofBasket(overview.moneyLines),
  contributions: ofBasket(overview.contributions),
  jumps: g => overview.jumps(g.events, closes(g.closes)),
  slices: g => overview.slices(g.of, g.most),
  stockChart: g => overview.stockChart(g.events, closes(g.closes), g.symbol, g.today),
  now: g =>
    today.now(
      {
        events: g.events,
        closes: closes(g.closes),
        names: map(g.names),
        cases: new Map(Object.entries(g.cases).map(([s, c]) => [s, cases.readCase(c)])),
        bounds: g.bounds,
      },
      g.today
    ),
  decide: g => plan.decide(g.stocks, g.cash, g.value, g.bounds, g.today),
  checked: g => {
    const x = cases.checked(g.said, g.price, g.today);
    return [x.good, x.wrong];
  },
  follow: g => cases.follow(g.now, g.old),
  afterSplits: g => cases.afterSplits(g.case, g.ratio),
  reached: g => cases.reached(g.case, g.price, g.today),
  hear: g => cases.hear(g.old, g.said, g.today),
  setByUser: g => cases.setByUser(g.old, g.today, g.own),
  compare: g => {
    const x = alerts.compare(g.saved, g.now, new Set(g.unsure), g.today);
    return [x.fresh, x.back, x.over];
  },
  read: g => upload.read(g.text),
  scan,
};

let numbers = 0;
/** Where two answers differ, or null. A rounding rest is no difference: of 250,000 less 250,000 it is about 0.00000001. */
function differs(a, b, at = '') {
  if (typeof a === 'number' && typeof b === 'number') {
    numbers++;
    return Math.abs(a - b) <= Math.max(1e-7, 1e-9 * Math.abs(a))
      ? null
      : `${at}: Python ${a}, TypeScript ${b}`;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) return `${at}: not the same kind`;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a) || !(k in b)) return `${at}.${k}: only in ${k in a ? 'Python' : 'TypeScript'}`;
      const found = differs(a[k], b[k], `${at}.${k}`);
      if (found) return found;
    }
    return null;
  }
  return a === b ? null : `${at}: Python ${JSON.stringify(a)}, TypeScript ${JSON.stringify(b)}`;
}

const asked = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const count = {};
const wrong = [];
for (const [i, x] of asked.entries()) {
  const mine = (count[x.name] ??= { asked: 0, refused: 0, wrong: 0 });
  mine.asked++;
  let got;
  try {
    got = { answer: plain(ASK[x.name](structuredClone(x.given))) };
  } catch (e) {
    got = e instanceof changes.Refused ? { refused: e.message } : { failed: e.stack };
  }
  if ('refused' in x) mine.refused++;
  const want = 'refused' in x ? { refused: x.refused } : { answer: x.answer };
  // the text quotes the line in another way
  if (x.name === 'read' && got.refused && want.refused) continue;
  const found = differs(want, got);
  if (found) {
    mine.wrong++;
    wrong.push(`${i} ${x.name}${found}${got.failed ? `\n${got.failed}` : ''}`);
  }
}
await vite.close();
const say = x => process.stdout.write(`${x}\n`);
for (const [name, x] of Object.entries(count))
  say(`${name.padEnd(14)} ${x.asked} asked, ${x.refused} refused, ${x.wrong} different`);
say(`${asked.length} questions, ${numbers} numbers compared, ${wrong.length} different`);
wrong.slice(0, 20).forEach(say);
process.exitCode = wrong.length ? 1 : 0;
