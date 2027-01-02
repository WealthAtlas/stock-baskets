/**
 * What Claude is asked by the app, one file per question. It knows nothing of how Claude is run, nor of cash, amounts or
 * quantities.
 *
 * - `strategy`: draft how a basket decides, from its bio. The user saves it; every other question hears it
 * - `rules`: turn bio and strategy into searches of the market. Asked when a scan starts
 * - `ideas`: which companies fit that such searches miss? Code looks each up before anything else is done with it
 * - `belongs`: which of the companies that passed are not what the bio asks for?
 * - `opinion`: may this stock be bought, and at which prices to act?
 * - `holding`: does the reason for a stock that is held still stand, and at which prices to act?
 * - `news`: for a stock that is held: has anything new come out that touches the reason for it?
 * - `levels`: the part of `opinion` and `holding` that asks for the prices and the day
 * - `comparison`: all of them side by side: how much of the basket does each deserve?
 *
 * Claude may name a stock, but judges only those that code has found and read, and business/case.ts refuses prices that can't be right.
 * Raise a question's `version` when its words or data change: it is saved with each answer.
 */

/** What every basket is for. There is no target to fill in: nobody knows beforehand what a basket can return, only what may be lost. */
export const GOAL = `The aim is the highest yearly return that the risk allowed by the description can give. There is no target and no upper limit. What counts is the likely rise for the time
it takes, against what is lost if it goes wrong and how likely that is: not how far it could rise if all goes well, or the wildest stock would always win. Read the risk from the
description, then the strategy. Where big swings or losses are accepted, one that moves a lot, makes a loss or hangs on one event is welcome when the gain is worth it, and a slow one is
not. Where they say nothing of risk, take a moderate one: a fall that a diversified basket of single stocks usually has, and no bets on one event.`;

/** A JSON schema, as far as it is used here. */
export type Shape = Record<string, unknown> & { type: string | string[] };

export interface Question {
  version: number;
  system: string;
  /** the answer's, all required, in the order Claude should think them through */
  fields: Record<string, Shape>;
  /** an answer without a web search is then worth nothing */
  search?: boolean;
}

/** Puts it to Claude: the answer, and how many web searches it took. */
export type Ask = (x: {
  prompt: string;
  system: string;
  schema: object;
  search: boolean;
}) => Promise<{ answer: Record<string, unknown>; searches: number }>;

export class Unusable extends Error {}

function is(x: unknown, of: string | string[]): boolean {
  return [of].flat().some(name => {
    if (name === 'null') return x === null;
    if (name === 'array') return Array.isArray(x);
    if (name === 'integer') return Number.isInteger(x);
    return typeof x === name;
  });
}

/** Throws when the answer can't be used. */
export async function put<T>(q: Question, ask: Ask, prompt: string): Promise<T> {
  const schema = {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(q.fields),
    properties: q.fields,
  };
  const search = q.search ?? false;
  const { answer, searches } = await ask({ prompt, system: q.system, schema, search });
  for (const [name, f] of Object.entries(q.fields)) {
    const x = answer[name];
    if (!is(x, f.type) || (Array.isArray(f.enum) && !f.enum.includes(x)))
      throw new Unusable(`Claude's answer is not usable: ${name} is ${JSON.stringify(x)}`);
  }
  if (search && !searches) throw new Unusable('Claude did not search the web');
  const out = Object.fromEntries(Object.keys(q.fields).map(k => [k, answer[k]]));
  return { ...out, version: q.version } as T;
}
