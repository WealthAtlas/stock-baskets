/**
 * The database in the browser. A row has the names that the pages and the old database use.
 *
 * A change to a table is a new version here; to one in a backup (KEPT), also `VERSION` in backup.ts, which reads what earlier
 * versions wrote.
 */
import Dexie, { type EntityTable, type Table } from 'dexie';
import type { Strategy } from '../advisor/strategy';
import type { Alert } from '../business/alerts';
import type { Case } from '../business/case';
import type { Day } from '../business/days';
import type { Kind } from '../business/growth';

/** Yahoo's symbol of an index, stock or fund that a basket is compared with, and a name. */
export interface Index {
  symbol: string;
  name: string;
}
export interface BasketRow {
  id: number;
  name: string;
  currency: string;
  /** where it buys: the currencies of the markets */
  markets: string[];
  /** in the user's order */
  indexes: Index[];
}
/** Every version is kept; the last one counts. */
export interface BioRow {
  id: number;
  basket_id: number;
  day: Day;
  bio: string;
  note: string;
}
export interface StrategyRow {
  id: number;
  basket_id: number;
  day: Day;
  strategy: Strategy;
  note: string;
}
export interface CaseRow {
  id: number;
  basket_id: number;
  symbol: string;
  content: Case;
}
export interface EventRow {
  id: number;
  basket_id: number;
  day: Day;
  kind: Kind;
  amount: number;
  symbol: string;
  quantity: number;
  note: string;
  /** the buy that this capital was added with, to pay for it */
  for_buy: number | null;
}
export interface AssetRow {
  id: number;
  basket_id: number;
  /** the user's short code for it, unique in the basket */
  symbol: string;
  name: string;
  kind: string;
  /** JavaScript that gives the prices; "" when they are only uploaded */
  script: string;
  added: Day;
}
export interface SavedPrice {
  /** as traded on its day */
  price: number;
  /** the day was over: a script never changes it any more */
  final: boolean;
  by_hand: boolean;
}
/** All prices of one asset. Basket 0 holds the indexes, each under its `indexKey`. */
export interface PriceRow {
  basket_id: number;
  symbol: string;
  days: Record<Day, SavedPrice>;
}
/** One that a script told of. */
export interface SplitRow {
  id: number;
  basket_id: number;
  symbol: string;
  day: Day;
  ratio: number;
}
export interface FetchRow {
  basket_id: number;
  symbol: string;
  /** the first day ever asked for */
  asked_from: Day | null;
  /** when the script last gave prices */
  at: string | null;
  /** what went wrong since, or "" */
  error: string;
}
/** A daily look at the news of a held stock: Claude's answer, or why there is none after so many tries. */
export interface NewsRow {
  basket_id: number;
  symbol: string;
  day: Day;
  answer: Record<string, unknown> | null;
  error: string;
  tries: number;
}
/** What Claude does for a basket, one at a time: see jobs.ts. */
export interface JobRow {
  basket_id: number;
  what: 'scan' | 'analysis' | 'check' | 'news';
  /** of a check */
  symbol: string;
  began: number;
  running: boolean;
  step: string;
  /** why it did not finish, or "" */
  error: string;
  /** what it found is saved: it is not done again */
  saved: boolean;
  /** each stock that Claude is asked about, as the answers come */
  checks?: JobCheck[];
}
/** `symbol`: as the basket calls it, or else as the scan does. */
export interface JobCheck {
  symbol: string;
  name: string;
  done: boolean;
  verdict: string;
  summary: string;
  error: string;
}
export type Saved = Record<string, unknown> & { at: string };

class Baskets extends Dexie {
  baskets!: EntityTable<BasketRow, 'id'>;
  bios!: EntityTable<BioRow, 'id'>;
  strategies!: EntityTable<StrategyRow, 'id'>;
  cases!: EntityTable<CaseRow, 'id'>;
  events!: EntityTable<EventRow, 'id'>;
  assets!: EntityTable<AssetRow, 'id'>;
  prices!: Table<PriceRow, [number, string]>;
  splits!: EntityTable<SplitRow, 'id'>;
  fetches!: Table<FetchRow, [number, string]>;
  rules!: Table<{ basket_id: number; rules: Record<string, unknown> }, number>;
  scans!: EntityTable<{ id: number; basket_id: number; scan: Saved }, 'id'>;
  analyses!: EntityTable<{ id: number; basket_id: number; analysis: Saved }, 'id'>;
  alerts!: EntityTable<Alert, 'id'>;
  news!: Table<NewsRow, [number, string, Day]>;
  /** when each basket was last looked at for alerts */
  watched!: Table<{ basket_id: number; at: string }, number>;
  /** only those that the user saved */
  settings!: Table<{ name: string; value: unknown }, string>;
  /** not in a backup: when the user last changed something, the last backup, what went wrong with it, the last look at all prices, and when these were last sent */
  notes!: Table<
    { name: 'changed' | 'backed_up' | 'backup_error' | 'refreshed' | 'prices_sent'; value: string },
    string
  >;
  /** not in a backup: every stock of a market, the largest company first */
  lists!: Table<{ code: string; at: number; rows: Index[] }, string>;
  /** not in a backup */
  jobs!: Table<JobRow, number>;
  /** not in a backup: what a job got from outside so far, so that it can go on after the page was closed */
  answers!: Table<{ basket_id: number; key: string; value: unknown }, [number, string]>;

  constructor() {
    super('stock-baskets');
    this.version(1).stores({
      baskets: '++id',
      bios: '++id, basket_id',
      strategies: '++id, basket_id',
      cases: '++id, basket_id',
      events: '++id, basket_id, for_buy',
      assets: '++id, basket_id, &[basket_id+symbol]',
      prices: '[basket_id+symbol], basket_id',
      splits: '++id, basket_id, &[basket_id+symbol+day]',
      fetches: '[basket_id+symbol], basket_id',
      rules: 'basket_id',
      scans: '++id, basket_id',
      analyses: '++id, basket_id',
      alerts: '++id, basket_id',
      news: '[basket_id+symbol+day], basket_id',
      watched: 'basket_id',
      settings: 'name',
      notes: 'name',
      lists: 'code',
      logs: '++id, day',
    });
    this.version(2).stores({ jobs: 'basket_id', answers: '[basket_id+key], basket_id' });
    this.version(3).stores({ logs: null }); // they are in memory now
  }
}

export const db = new Baskets();

/** What belongs to one basket, beside the basket itself. */
export const OF_BASKET = [
  'bios',
  'strategies',
  'cases',
  'events',
  'assets',
  'prices',
  'splits',
  'fetches',
  'rules',
  'scans',
  'analyses',
  'alerts',
  'news',
  'watched',
] as const;
/** What Claude is doing in a basket. */
export const OF_JOB = ['jobs', 'answers'] as const;
/** What a backup holds. */
export const KEPT = ['baskets', ...OF_BASKET, 'settings'] as const;
