/**
 * Runs an asset's price script in the wealth-runner, where it may use the network and nothing else. The answer is checked here,
 * so that a broken script gives an error and never a wrong price.
 */
import { isDay, type Day } from '../business/days';
import { runner } from './net';

/** What went wrong, for the user. */
export class ScriptError extends Error {}

export interface Answer {
  /** as traded on the day */
  prices: Record<Day, number>;
  splits: Record<Day, number>;
  name: string;
  /** "" when the script doesn't say */
  currency: string;
}

const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

function numbers(what: string, x: unknown, since: Day, until: Day): Record<Day, number> {
  if (!isObject(x)) throw new ScriptError(`${what} must be an object with a number for each day`);
  const out: Record<Day, number> = {};
  for (const [day, value] of Object.entries(x)) {
    if (!isDay(day)) throw new ScriptError(`${what}: '${day}' is not a day written as 2026-12-29`);
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
      throw new ScriptError(`${what}: ${JSON.stringify(value)} on ${day} is not a number above 0`);
    if (since <= day && day <= until) out[day] = value;
  }
  return out;
}

export function read(answer: unknown, since: Day, until: Day): Answer {
  if (!isObject(answer)) throw new ScriptError('The script must return an object with prices');
  const prices = numbers('prices', answer.prices, since, until);
  if (!Object.keys(prices).length)
    throw new ScriptError(`The script has no price from ${since} to ${until}`);
  return {
    prices,
    splits: numbers('splits', answer.splits || {}, since, until),
    name: String(answer.name || ''),
    currency: String(answer.currency || ''),
  };
}

/** The prices and splits from `since` to `until`. Throws, also when the prices are in another currency. */
export async function run(
  script: string,
  since: Day,
  until: Day,
  currency: string
): Promise<Answer> {
  const said = await runner<{ ok?: unknown; error?: string }>('/script', {
    script,
    from: since,
    to: until,
  });
  if (said.error !== undefined) throw new ScriptError(said.error);
  const answer = read(said.ok, since, until);
  if (answer.currency && answer.currency !== currency)
    throw new ScriptError(
      `The prices are in ${answer.currency}, and this basket is in ${currency}`
    );
  return answer;
}
