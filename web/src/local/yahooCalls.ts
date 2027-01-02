/** Yahoo Finance's addresses, called through the wealth-runner, and the session that some want. Not an official API. */
import { NoAnswer, runner } from './net';

const HOST = 'https://query1.finance.yahoo.com';
const HEADERS = { 'User-Agent': 'Mozilla/5.0' }; // a longer one, as a browser sends, got 429 on 30 December 2026
const MODULES =
  'price,summaryDetail,defaultKeyStatistics,financialData,assetProfile,calendarEvents,earningsTrend';

/** How long the runner keeps an answer, in seconds. There is a price in most of them. */
const KEPT = 3600;
const DAY = 86_400;

export type Asked =
  /** Daily closes with splits and dividends, of so many days up to now. */
  | { call: 'chart'; symbol: string; days: number }
  /** The figures of one company or fund. */
  | { call: 'summary'; symbol: string }
  /** What `summary` lacks or has in pence: the next results, the price to book of London. Up to 100. */
  | { call: 'quote'; symbols: string[] }
  /** Stocks that pass filters: `query` is Yahoo's own tree of operators. Up to 250 a page. */
  | { call: 'screen'; query: object; offset: number; size: number };

interface Wanted {
  path: string;
  query: Record<string, string>;
  /** it needs the session */
  crumb?: true;
  body?: object;
  /** What the answer is kept under: all that changes it, but not the session or the time. Without it, it is not kept. */
  key?: string;
}
function wanted(x: Asked): Wanted {
  switch (x.call) {
    case 'chart': {
      const to = Math.floor(Date.now() / 1000);
      const query = { period1: `${to - x.days * DAY}`, period2: `${to}`, interval: '1d' };
      const path = `/v8/finance/chart/${encodeURIComponent(x.symbol)}`;
      const key = `chart ${x.symbol} ${x.days}`;
      return { path, query: { ...query, events: 'div,split' }, key };
    }
    case 'summary': {
      const path = `/v10/finance/quoteSummary/${encodeURIComponent(x.symbol)}`;
      const key = `summary ${x.symbol} ${MODULES}`;
      return { path, query: { modules: MODULES }, crumb: true, key };
    }
    case 'quote': {
      const query = { symbols: x.symbols.join(','), formatted: 'false' };
      return { path: '/v7/finance/quote', query, crumb: true };
    }
    case 'screen': {
      const body = {
        offset: x.offset,
        size: x.size,
        sortField: 'intradaymarketcap',
        sortType: 'DESC',
        quoteType: 'EQUITY',
        userId: '',
        userIdType: 'guid',
        query: x.query,
      };
      const query = { lang: 'en-US', region: 'US' };
      const key = `screen ${JSON.stringify(body)}`;
      return { path: '/v1/finance/screener', query, crumb: true, body, key };
    }
  }
}

interface Answer {
  status: number;
  headers: [string, string][];
  text: string;
}
const get = (url: string, more: object = {}) =>
  runner<Answer>('/fetch', { url, headers: HEADERS, ...more });
const fine = ({ status }: Answer) => status >= 200 && status < 300;

/** a promise, so that questions side by side share one */
let session: Promise<{ cookie: string; crumb: string }> | undefined;

async function newSession() {
  const redirect = 'manual';
  const first = await get('https://fc.yahoo.com', { redirect }); // answers 404, with the cookie
  const cookies = first.headers.filter(([name]) => name === 'set-cookie');
  const cookie = cookies.map(([, x]) => x.split(';')[0]).join('; ');
  const headers = { ...HEADERS, cookie };
  const second = await get(`${HOST}/v1/test/getcrumb`, { redirect, headers });
  const crumb = second.text;
  if (!fine(second) || !crumb || crumb.length > 40)
    throw new NoAnswer(`Yahoo gave no session (${second.status})`, 502);
  return { cookie, crumb };
}

async function send({ path, query, crumb, body, key }: Wanted, refresh: boolean): Promise<Answer> {
  const headers: Record<string, string> = { ...HEADERS };
  if (crumb) {
    session ??= newSession().catch((e: Error) => {
      session = undefined;
      throw e;
    });
    const now = await session;
    headers.cookie = now.cookie;
    query = { ...query, crumb: now.crumb };
  }
  if (body) headers['Content-Type'] = 'application/json';
  return get(`${HOST}${path}?${new URLSearchParams(query)}`, {
    headers,
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    ...(key && { cache: { key: `yahoo ${key}`, ttl: KEPT, refresh } }),
  });
}

/** What Yahoo said, untouched; up to an hour ago, but for quotes. `refresh`: now. */
export async function yahoo<T>(asked: Asked, refresh = false): Promise<T> {
  const x = wanted(asked);
  let answer = await send(x, refresh);
  if (answer.status === 401 && x.crumb) {
    session = undefined; // it ran out
    answer = await send(x, refresh);
  }
  if (answer.status === 404) throw new NoAnswer('Yahoo does not know it', 404);
  if (!fine(answer)) throw new NoAnswer(`Yahoo answered ${answer.status}`, 502);
  try {
    return JSON.parse(answer.text) as T;
  } catch (e) {
    // a page in the place of the figures, which would be kept for an hour
    if (refresh || !x.key) throw e;
    return yahoo<T>(asked, true);
  }
}
