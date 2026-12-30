// The other half of ops/compare_routes.py: does with src/local what was done with Python, and compares.
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import { createServer } from 'vite';
import { count as numbers, differs, plain } from './differs.mjs';

const { sessions, scripts, lists, companies, screens, questions } = JSON.parse(
  readFileSync(process.argv[2], 'utf8')
);

// --- what the browser has, and the runner and ntfy without a network

globalThis.location = { origin: 'http://127.0.0.1:8772' };
const queues = new Map();
Object.defineProperty(globalThis.navigator, 'locks', {
  value: {
    request(name, options, work = options) {
      if (options.ifAvailable && queues.has(name)) return Promise.resolve(work(null));
      const mine = (queues.get(name) ?? Promise.resolve()).then(() => work({ name }));
      const over = mine
        .catch(() => {})
        .then(() => {
          if (queues.get(name) === over) queues.delete(name);
        });
      queues.set(name, over);
      return mine;
    },
  },
});
const NUMBER = /(?<![\w.])-?\d+(\.\d+)?(e[+-]?\d+)?(?![\w.]*\w)/gi;
/** A question in words, without spaces, and its numbers: the two round 78.125 each in its own way, and write 15.0 and 15. */
function parts(q) {
  const text = (q.system + q.prompt)
    .replace(/\\u([0-9a-f]{4})/g, (_, x) => String.fromCharCode(parseInt(x, 16)))
    .replace(/\s+/g, '')
    // their order says nothing
    .replace(/("median_of_its_sector":\{)([^}]*)/g, (_, x, some) => x + some.split(',').sort());
  return {
    words: text.replace(NUMBER, '#'),
    numbers: [...text.matchAll(NUMBER)].map(x => Number(x[0])),
  };
}
const known = questions.map(q => ({ ...parts(q), q }));
/** The same question to Python, or null. */
function find(asked) {
  const { words, numbers } = parts(asked);
  const off = x => x.numbers.map((n, i) => Math.abs(n - numbers[i]) / Math.max(1e-9, Math.abs(n)));
  const sum = some => some.reduce((a, b) => a + b, 0);
  return known
    .filter(x => x.words === words)
    .map(x => ({ q: x.q, off: off(x) }))
    .filter(x => x.off.every(d => d < 0.0015))
    .reduce((a, b) => (sum(b.off) < a.sum ? { q: b.q, sum: sum(b.off) } : a), {
      q: null,
      sum: Infinity,
    }).q;
}
/** Where a question departs from the one of Python that is most like it. */
function nearest(asked) {
  const mine = (asked.system + asked.prompt).replace(/\s+/g, '');
  const same = other => {
    let i = 0;
    while (i < mine.length && mine[i] === other[i]) i++;
    return i;
  };
  const [at, other] = questions
    .map(q => (q.system + q.prompt).replace(/\s+/g, ''))
    .map(k => [same(k), k])
    .reduce((a, b) => (b[0] > a[0] ? b : a), [0, '']);
  const part = text => text.slice(Math.max(0, at - 150), at + 150);
  return `\n  Python: ${part(other)}\n  TypeScript: ${part(mine)}`;
}
/** Jobs of the runner, and what was asked more often than needed. */
let jobs = [];
const strange = [];
/** These sessions never type a name: a question for all stocks of a market is then a search without a filter, not the list to type from. */
let withClaude = false;
/** The page is closed after so many more calls: nothing is answered any more. */
let open = Infinity;
let calls = 0;
let sent = [];
const answers = {
  '/script': x => scripts[x.script] ?? { error: `Python never ran this script: ${x.script}` },
  '/ask': x => {
    const said = find(x);
    if (!said) strange.push(nearest(x));
    if (jobs.some(j => j.prompt === x.prompt && j.system === x.system))
      twice.push(x.prompt.slice(0, 200));
    jobs.push({
      prompt: x.prompt,
      system: x.system,
      said: said ?? { error: 'Python did not ask this' },
    });
    return { job: String(jobs.length - 1) };
  },
  '/yahoo': x => {
    const of = companies[x.symbol];
    const missing = { error: 'Yahoo does not know it', status: 404 };
    if (x.call === 'summary')
      return of?.summary ? { quoteSummary: { result: [of.summary] } } : missing;
    if (x.call === 'quote')
      return { quoteResponse: { result: x.symbols.flatMap(s => companies[s]?.quote ?? []) } };
    if (x.call === 'chart') {
      if (!of?.chart) return missing;
      const from = of.chart.timestamp.findIndex(t => t >= x.from);
      const cut = some => some.slice(from);
      const { meta, timestamp, indicators } = of.chart;
      const [{ close, volume }] = indicators.quote;
      const part = {
        quote: [{ close: cut(close), volume: cut(volume) }],
        ...(indicators.adjclose && {
          adjclose: [{ adjclose: cut(indicators.adjclose[0].adjclose) }],
        }),
      };
      return { chart: { result: [{ meta, timestamp: cut(timestamp), indicators: part }] } };
    }
    if (x.query.operands.length > 2 || withClaude) {
      const found = screens.find(s => !differs(s.asked, x.query));
      if (!found) strange.push(`a search: ${JSON.stringify(x.query)}`);
      return { finance: { result: [found?.said ?? { total: 0, quotes: [] }] } };
    }
    const region = x.query.operands[0].operands[1];
    const code = { gb: 'GBP', in: 'INR', us: 'USD', de: 'EUR' }[region];
    const quotes = lists[code].map(s => ({
      symbol: s.symbol,
      longName: s.name,
      currency: code,
      quoteType: 'EQUITY',
    }));
    return { finance: { result: [{ total: quotes.length, quotes }] } };
  },
};
const twice = [];
globalThis.fetch = async (url, { body } = {}) => {
  const path = url.replace('http://127.0.0.1:8771', '');
  if (path === '/yahoo' || path.startsWith('/ask')) {
    calls++;
    if (open-- <= 0) return new Promise(() => {});
  }
  if (path.startsWith('/ask/')) {
    const { answer, searches, error } = jobs[path.slice(5)].said;
    const said = error ? { state: 'failed', error } : { state: 'done', answer, searches };
    return { ok: true, status: 200, json: async () => said };
  }
  const x = JSON.parse(body);
  if (url === 'https://ntfy.sh/') {
    const down = x.title.includes('down');
    if (!down) sent.push({ title: x.title, message: x.message });
    return { ok: !down, status: down ? 500 : 200 };
  }
  const { status = 200, ...answer } = answers[path](x);
  return { ok: status === 200, status, json: async () => answer };
};

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
  logLevel: 'error',
});
const [{ answer }, { put }, { db }, watch, { goOn }] = await Promise.all(
  ['routes', 'backup', 'db', 'watch', 'jobs'].map(x => vite.ssrLoadModule(`/src/local/${x}.ts`))
);

// --- the comparison

/** Moments of the two runs, and what is random. */
const OWN = ['prices_at', 'at', 'checked', 'sent', 'topic', 'scored_against', 'medians_at'];
/** An asset whose name or script changed goes to the end in Python, and stays in its place here. */
const bySymbol = x =>
  Array.isArray(x) && x[0]?.symbol && 'script' in x[0]
    ? [...x].sort((a, b) => (a.symbol < b.symbol ? -1 : 1))
    : x;
const clean = x =>
  typeof x === 'string'
    ? x.replaceAll('"', "'").replace(/\d+\.\d+/g, n => Number(n).toPrecision(5))
    : Array.isArray(x)
      ? bySymbol(x).map(clean)
      : x && typeof x === 'object'
        ? Object.fromEntries(
            Object.entries(x).map(([k, v]) => [k, OWN.includes(k) ? v !== null : clean(v)])
          )
        : x;
/** Python counts some ids again after a basket was deleted, and orders the texts of one day by them. */
const changelog = rows => [
  ...rows.filter(e => e.type === 'event').map(e => ({ ...e, id: Math.max(e.id, 0) })),
  ...rows
    .filter(e => e.type !== 'event')
    .map(e => JSON.stringify({ ...e, id: 0, basket_id: 0 }, Object.keys(e).sort()))
    .sort(),
];
/** `brought`: a phone is on only in the folder where it was turned on. */
const cleanAnswer = (x, brought) => {
  const out = clean(x);
  if (!out) return out;
  if (out.changelog) out.changelog = changelog(out.changelog);
  if (out.rows) out.rows = out.rows.map(a => ({ ...a, id: 0 }));
  if (brought) delete out.phone;
  if (out.added) out.added.sort();
  delete out.job; // compared at its end; news is no job in Python
  delete out.news_unread; // the server reads it by itself
  return out;
};
/** FastAPI and the page refuse what can't be read in other words. */
const sameRefusal = (a, b) =>
  a.status === 422 || a.refused.startsWith("A limit can't be right")
    ? b.refused !== undefined
    : a.refused.replace("Yahoo's screener did not answer: ", '') === b.refused &&
      a.missing === b.missing;

const count = {};
const wrong = [];
let closed = 0;
/** What Claude does in the background, to its end. `closing`: the page is closed on the way, and opened again. */
async function finish(id, closing) {
  const job = () => answer('GET', `/baskets/${id}/job`);
  if (closing) {
    for (let before = -1; before !== calls && (await job()).running;) {
      before = calls;
      await wait(15);
    }
    if ((await job()).running) {
      closed++;
      queues.clear();
      open = Infinity;
      await goOn();
    }
  }
  for (let i = 0; (await job()).running; i++) {
    if (i > 5000) throw new Error('It does not end');
    await wait(1);
  }
  open = Infinity;
  await wait(1); // its lock
  return job();
}

for (const [n, { backup, done, closes }] of sessions.entries()) {
  jobs = [];
  await db.delete();
  await db.open();
  if (backup) await put(backup);
  withClaude = Boolean(closes);
  for (const [i, x] of done.entries()) {
    const name = x.look
      ? 'a look for alerts'
      : `${x.method} ${x.path.replace(/\?.*/, '').replace(/\/(\d+|assets\/[^/]+)(?=\/|$)/g, m => (m[1] === 'a' ? '/assets/:s' : '/:n'))}`;
    const works = x.work || x.news;
    const closing = closes && works && i % 2 === 0;
    if (closing) open = (i * 7919) % 60;
    if (x.method === 'POST') jobs = [];
    const mine = (count[name] ??= { asked: 0, refused: 0, wrong: 0 });
    mine.asked++;
    let got;
    try {
      if (x.look) {
        sent = [];
        await watch.check(x.look);
        got = { answer: sent };
      } else got = { answer: await answer(x.method, x.path, x.body ?? undefined) };
      if (works) {
        const ended = await finish(x.path.split('/')[2], closing);
        got = { answer: x.work ? ended : null }; // Python has no word for news that failed
      }
    } catch (e) {
      got = { refused: e.message, missing: e.missing ?? null };
    }
    let found = null;
    if ('refused' in x) {
      mine.refused++;
      if (!sameRefusal(x, got))
        found = `: Python refused ${JSON.stringify([x.refused, x.missing])}, TypeScript ${JSON.stringify(got).slice(0, 300)}`;
    } else if ('refused' in got) found = `: TypeScript refused ${got.refused}`;
    else {
      const both = [works ? (x.work ?? null) : x.answer, plain(got.answer)];
      const [a, b] = Array.isArray(x.answer)
        ? both.map(clean)
        : both.map(y => cleanAnswer(y, Boolean(backup)));
      found = differs(a, b);
    }
    if (found) {
      mine.wrong++;
      wrong.push(`session ${n}, step ${i}, ${name} ${JSON.stringify(x.body)}${found}`);
    }
  }
}
await vite.close();
if (twice.length) wrong.unshift(`${twice.length} questions were asked twice, such as: ${twice[0]}`);
if (strange.length)
  wrong.unshift(
    `${strange.length} questions that Python did not ask, such as ${strange.slice(0, 3).join('')}`
  );
const say = x => process.stdout.write(`${x}\n`);
for (const [name, x] of Object.entries(count))
  say(`${name.padEnd(42)} ${x.asked} asked, ${x.refused} refused, ${x.wrong} different`);
const asked = Object.values(count).reduce((a, x) => a + x.asked, 0);
say(`${asked} requests, ${numbers()} numbers compared, ${wrong.length} different`);
say(
  `${questions.length} questions of Python to Claude; the page was closed ${closed} times while it worked`
);
wrong.slice(0, 12).forEach(say);
process.exit(wrong.length ? 1 : 0);
