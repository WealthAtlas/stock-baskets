// The other half of ops/compare_routes.py: does with src/local what was done with Python, and compares.
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { createServer } from 'vite';
import { count as numbers, differs, plain } from './differs.mjs';

const { sessions, scripts, lists } = JSON.parse(readFileSync(process.argv[2], 'utf8'));

// --- what the browser has, and the runner and ntfy without a network

globalThis.location = { origin: 'http://127.0.0.1:8772' };
const queues = new Map();
Object.defineProperty(globalThis.navigator, 'locks', {
  value: {
    request(name, work) {
      const mine = (queues.get(name) ?? Promise.resolve()).then(work);
      queues.set(
        name,
        mine.catch(() => {})
      );
      return mine;
    },
  },
});
let sent = [];
const answers = {
  '/script': x => scripts[x.script] ?? { error: `Python never ran this script: ${x.script}` },
  '/yahoo': x => {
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
globalThis.fetch = async (url, { body }) => {
  const x = JSON.parse(body);
  if (url === 'https://ntfy.sh/') {
    const down = x.title.includes('down');
    if (!down) sent.push({ title: x.title, message: x.message });
    return { ok: !down, status: down ? 500 : 200 };
  }
  const answer = answers[url.replace('http://127.0.0.1:8771', '')](x);
  return { ok: true, status: 200, json: async () => answer };
};

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
  logLevel: 'error',
});
const [{ answer }, { put }, { db }, watch] = await Promise.all(
  ['routes', 'backup', 'db', 'watch'].map(x => vite.ssrLoadModule(`/src/local/${x}.ts`))
);

// --- the comparison

/** Moments of the two runs, and what is random. */
const OWN = ['prices_at', 'at', 'checked', 'sent', 'topic'];
/** An asset whose name or script changed goes to the end in Python, and stays in its place here. */
const bySymbol = x =>
  Array.isArray(x) && x[0]?.symbol && 'script' in x[0]
    ? [...x].sort((a, b) => (a.symbol < b.symbol ? -1 : 1))
    : x;
const clean = x =>
  Array.isArray(x)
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
  if (out.changelog) out.changelog = changelog(out.changelog);
  if (out.rows) out.rows = out.rows.map(a => ({ ...a, id: 0 }));
  if (brought) delete out.phone;
  return out;
};
/** FastAPI and the page refuse what can't be read in other words. */
const sameRefusal = (a, b) =>
  a.status === 422 || a.refused.startsWith("A limit can't be right")
    ? b.refused !== undefined
    : a.refused === b.refused && a.missing === b.missing;

const count = {};
const wrong = [];
for (const [n, { backup, done }] of sessions.entries()) {
  await db.delete();
  await db.open();
  if (backup) await put(backup);
  for (const [i, x] of done.entries()) {
    const name = x.look
      ? 'a look for alerts'
      : `${x.method} ${x.path.replace(/\?.*/, '').replace(/\/(\d+|assets\/[^/]+)(?=\/|$)/g, m => (m[1] === 'a' ? '/assets/:s' : '/:n'))}`;
    const mine = (count[name] ??= { asked: 0, refused: 0, wrong: 0 });
    mine.asked++;
    let got;
    try {
      if (x.look) {
        sent = [];
        await watch.check(x.look);
        got = { answer: sent };
      } else got = { answer: await answer(x.method, x.path, x.body ?? undefined) };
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
      const both = [x.answer, plain(got.answer)];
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
const say = x => process.stdout.write(`${x}\n`);
for (const [name, x] of Object.entries(count))
  say(`${name.padEnd(42)} ${x.asked} asked, ${x.refused} refused, ${x.wrong} different`);
const asked = Object.values(count).reduce((a, x) => a + x.asked, 0);
say(`${asked} requests, ${numbers()} numbers compared, ${wrong.length} different`);
wrong.slice(0, 12).forEach(say);
process.exit(wrong.length ? 1 : 0);
