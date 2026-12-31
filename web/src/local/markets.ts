/** The currencies, each with its market, and the price scripts to start from (configs/). A market is known by its currency. */
import convert from '../../../configs/convert.js?raw';
import type { Day } from '../business/days';

export interface Market {
  code: string;
  label: string;
  /** where stocks in this currency trade */
  market: string;
  timezone: string;
  /** it opens and closes, there */
  hours: readonly [string, string];
  /** ends the symbol of a stock there, in a scan and in a basket of another currency; the US has none */
  suffix: string;
  /** Yahoo's symbol -> label, the first is the default */
  indexes: Record<string, string>;
  /** money traded on a usual day: a stock with less is not picked */
  min_turnover: number;
  /** the markets that a new basket buys in, by their currency */
  start_with: readonly string[];
  /** no basket is kept in this currency */
  only_market: boolean;
}

export const MARKETS: Record<string, Market> = {
  EUR: {
    code: 'EUR',
    label: 'Euro',
    market: 'Germany, Xetra', // ASML is ASME there
    timezone: 'Europe/Berlin',
    hours: ['09:00', '17:30'],
    suffix: '.DE',
    indexes: { '^GDAXI': 'DAX', '^STOXX50E': 'Euro Stoxx 50', '^STOXX': 'Stoxx Europe 600' },
    min_turnover: 1_000_000,
    start_with: ['EUR'],
    only_market: true,
  },
  GBP: {
    code: 'GBP',
    label: 'Pound sterling',
    market: 'UK, London',
    timezone: 'Europe/London',
    hours: ['08:00', '16:30'],
    suffix: '.L',
    indexes: {
      'VWRP.L': 'FTSE All-World (VWRP)',
      '^FTAS': 'FTSE All-Share',
      '^FTSE': 'FTSE 100',
      '^FTMC': 'FTSE 250',
      '^FTLC': 'FTSE 350',
    },
    min_turnover: 1_000_000,
    start_with: ['GBP', 'USD', 'EUR'],
    only_market: false,
  },
  INR: {
    code: 'INR',
    label: 'Indian rupee',
    market: 'India, NSE',
    timezone: 'Asia/Kolkata',
    hours: ['09:15', '15:30'],
    suffix: '.NS',
    indexes: {
      '^CRSLDX': 'Nifty 500',
      '^NSEI': 'Nifty 50',
      '^NSMIDCP': 'Nifty Next 50',
      '^CNX100': 'Nifty 100',
      '^CNX200': 'Nifty 200',
      'NIFTYMIDCAP150.NS': 'Nifty Midcap 150',
      'NIFTYSMLCAP250.NS': 'Nifty Smallcap 250',
      '^CNXAUTO': 'Nifty Auto',
      '^NSEBANK': 'Nifty Bank',
      '^CNXENERGY': 'Nifty Energy',
      '^CNXFMCG': 'Nifty FMCG',
      '^CNXINFRA': 'Nifty Infrastructure',
      '^CNXIT': 'Nifty IT',
      '^CNXMETAL': 'Nifty Metal',
      '^CNXPHARMA': 'Nifty Pharma',
    },
    min_turnover: 50_000_000,
    start_with: ['INR'],
    only_market: false,
  },
  USD: {
    code: 'USD',
    label: 'US dollar',
    market: 'US',
    timezone: 'America/New_York',
    hours: ['09:30', '16:00'],
    suffix: '',
    indexes: {
      '^GSPC': 'S&P 500',
      '^NDX': 'Nasdaq 100',
      '^IXIC': 'Nasdaq Composite',
      '^DJI': 'Dow Jones Industrial Average',
      '^MID': 'S&P MidCap 400',
      '^RUT': 'Russell 2000',
    },
    min_turnover: 5_000_000,
    start_with: ['USD'],
    only_market: false,
  },
};
export const markets = Object.values(MARKETS);
/** Those that a basket can be kept in. */
export const currencies = markets.filter(m => !m.only_market);
/** All that are listed, by Yahoo's symbol. */
export const INDEXES: Record<string, string> = Object.assign({}, ...markets.map(m => m.indexes));

const files = import.meta.glob<string>('../../../configs/scripts/*.js', {
  query: '?raw',
  import: 'default',
  eager: true,
});
/** Scripts to start from, by name. */
export const TEMPLATES: Record<string, string> = Object.fromEntries(
  Object.entries(files).map(([path, text]) => [path.replace(/^.*\/|\.js$/g, ''), text])
);

// --- time

/** The day at the exchange. */
export const todayIn = (m: Market, now = new Date()): Day =>
  new Intl.DateTimeFormat('en-CA', { timeZone: m.timezone }).format(now);

/** The moment at which a clock at the exchange shows `time` (09:30) on that day. */
export function momentIn(m: Market, day: Day, time: string): number {
  const asked = Date.parse(`${day}T${time}:00Z`);
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: m.timezone,
    dateStyle: 'short',
    timeStyle: 'medium',
  });
  const ahead = (at: number) => Date.parse(`${clock.format(at).replace(' ', 'T')}Z`) - at;
  return asked - ahead(asked - ahead(asked));
}

// --- symbols

const removeSuffix = (s: string, suffix: string) =>
  suffix && s.endsWith(suffix) ? s.slice(0, -suffix.length) : s;
/** Nothing that would end the text between quotes in a script. */
const clean = (symbol: string) => symbol.replace(/['\\`\n\r\u2028\u2029]/g, '');
const fill = (template: string, symbol: string) =>
  TEMPLATES[template].replaceAll('__SYMBOL__', () => clean(symbol));
const convertTo = (code: string) => convert.replaceAll('__CURRENCY__', code);

/** Ends the symbol of a stock in a basket of another currency: ASME.DE, VOD.US. */
const tagOf = (m: Market) => m.suffix || '.US';

/** The symbol of a stock in all markets: RELIANCE is RELIANCE.NS, BRK.B is BRK-B, BP. is BP.L. */
function withMarket(m: Market, typed: string): string {
  const s = typed.trim().toUpperCase();
  if (m.suffix && (s.endsWith(m.suffix) || s.endsWith('.BO'))) return s;
  return s.replace(/\.+$/, '').replaceAll('.', '-') + m.suffix;
}

/** The market of a stock in a basket, and its symbol there. In a basket in pounds VOD and VOD.L are London's, VOD.US is not. */
export function place(home: Market, symbol: string): { market: Market; there: string } {
  const s = symbol.trim().toUpperCase();
  for (const m of markets) {
    const tag = tagOf(m);
    if (m !== home && s.endsWith(tag) && s !== tag)
      return { market: m, there: removeSuffix(s, tag) };
  }
  return { market: home, there: removeSuffix(s, tagOf(home)) || s };
}

/** Without the market: VOD.L is VOD in London. */
export const symbolThere = (m: Market, symbol: string) => removeSuffix(symbol, m.suffix);

/** What a basket calls a stock: only one from another market says which. */
export const ownSymbol = (home: Market, market: Market, symbol: string) =>
  market === home ? symbol : symbol + tagOf(market);

/**
 * What a scan and every source call a stock, whatever basket it is in: RELIANCE.NS, VOD.L, AAPL. Saved in scans. Yahoo's are the
 * same; a source that has others translates in its own file.
 */
export function marketSymbol(home: Market, symbol: string): string {
  const { market, there } = place(home, symbol);
  return withMarket(market, there);
}

/** Yahoo's symbol of what a basket is compared with: an index (^GDAXI), or any stock or fund as a basket calls it. */
export function indexSymbol(home: Market, typed: string): string {
  const s = typed.trim().toUpperCase();
  return s.startsWith('^') || s in INDEXES ? s : marketSymbol(home, s);
}

// --- scripts

/** The template that a new stock gets. */
export const FIRST_TEMPLATE = 'yahoo';

/** A template for a stock of a basket. Yahoo's prices from another market are converted. */
export function stockScript(home: Market, template: string, symbol: string): string {
  const { market, there } = place(home, symbol);
  if (template !== 'yahoo') return fill(template, there.trim().toUpperCase());
  const script = fill('yahoo', withMarket(market, there));
  return market === home ? script : script + convertTo(home.code);
}

/** Prices of an index in the currency of the basket, so that both have the same exchange rates in them. */
export const indexScript = (symbol: string, code: string) =>
  fill('yahoo', symbol) + convertTo(code);
