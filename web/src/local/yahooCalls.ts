/** Yahoo Finance's addresses, called through the wealth-runner, and the session that some want. Not an official API. */
import { NoAnswer, runner } from './net';

const HOST = 'https://query1.finance.yahoo.com';
const HEADERS = { 'User-Agent': 'Mozilla/5.0' }; // a longer one, as a browser sends, got 429 on 30 December 2026
const MODULES =
  'price,summaryDetail,defaultKeyStatistics,financialData,assetProfile,calendarEvents';

export type Asked =
  /** Daily closes with splits and dividends. `from` and `to` are seconds. */
  | { call: 'chart'; symbol: string; from: number; to: number }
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
}
function wanted(x: Asked): Wanted {
  switch (x.call) {
    case 'chart': {
      const query = { period1: `${x.from}`, period2: `${x.to}`, interval: '1d' };
      const path = `/v8/finance/chart/${encodeURIComponent(x.symbol)}`;
      return { path, query: { ...query, events: 'div,split' } };
    }
    case 'summary': {
      const path = `/v10/finance/quoteSummary/${encodeURIComponent(x.symbol)}`;
      return { path, query: { modules: MODULES }, crumb: true };
    }
    case 'quote': {
      const query = { symbols: x.symbols.join(','), formatted: 'false' };
      return { path: '/v7/finance/quote', query, crumb: true };
    }
    case 'screen':
      return {
        path: '/v1/finance/screener',
        query: { lang: 'en-US', region: 'US' },
        crumb: true,
        body: {
          offset: x.offset,
          size: x.size,
          sortField: 'intradaymarketcap',
          sortType: 'DESC',
          quoteType: 'EQUITY',
          userId: '',
          userIdType: 'guid',
          query: x.query,
        },
      };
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

async function send({ path, query, crumb, body }: Wanted): Promise<Answer> {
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
  });
}

/** What Yahoo said, untouched. */
export async function yahoo<T>(asked: Asked): Promise<T> {
  const x = wanted(asked);
  let answer = await send(x);
  if (answer.status === 401 && x.crumb) {
    session = undefined; // it ran out
    answer = await send(x);
  }
  if (answer.status === 404) throw new NoAnswer('Yahoo does not know it', 404);
  if (!fine(answer)) throw new NoAnswer(`Yahoo answered ${answer.status}`, 502);
  return JSON.parse(answer.text) as T;
}
