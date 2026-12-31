/**
 * Runs an asset's price script in the wealth-runner, where it may use the web and nothing else. The answer is checked here,
 * so that a broken script gives an error and never a wrong price.
 */
import { isDay, type Day } from '../business/days';
import source from '../../../configs/run-script.mjs?raw';
import { ONLY_NOW } from './jobs';
import { result } from './programs';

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

/**
 * macOS's own sandbox around Node: the web, and nothing of this Mac. Node's `--allow-net` alone also reaches unix sockets and every
 * local port, and there are programs behind those that do as they are told: a terminal, a broker's gateway.
 */
const SANDBOX = `(version 1)
(allow default)
(deny network*)
(deny file-write*)
(deny process-fork)
(deny signal)
(allow network-outbound (literal "/private/var/run/mDNSResponder"))
(allow network-outbound (remote tcp "*:443") (remote tcp "*:80"))
(deny network-outbound (remote tcp "localhost:*"))`;

/** Node with no files and no other programs. The code of the runner is a file too. */
const LOCKED = [
  ...['-p', SANDBOX],
  ...['node', '--permission', '--allow-net', '--input-type=module', '-e', source],
];
const TIMEOUT = 120_000;

/** `{ok: what the script gave}`, or `{error}` for the user. */
export async function start(
  script: string,
  from: Day,
  to: Day,
  timeout = TIMEOUT
): Promise<{ ok?: unknown; error?: string }> {
  const input = JSON.stringify({ script, from, to });
  const program = { program: '/usr/bin/sandbox-exec', args: LOCKED, input, timeout };
  const { stdout, stderr, stopped } = await result(ONLY_NOW, 'script', program);
  if (stopped === 'time')
    return { error: `The script did not finish in ${timeout / 1000} seconds` };
  if (stopped) return { error: 'The script gave too much' };
  try {
    return JSON.parse(stdout);
  } catch {
    return { error: `The script stopped without an answer. ${stderr.trim().slice(-300)}` };
  }
}

/** The prices and splits from `since` to `until`. Throws, also when the prices are in another currency. */
export async function run(
  script: string,
  since: Day,
  until: Day,
  currency: string
): Promise<Answer> {
  const said = await start(script, since, until);
  if (said.error !== undefined) throw new ScriptError(said.error);
  const answer = read(said.ok, since, until);
  if (answer.currency && answer.currency !== currency)
    throw new ScriptError(
      `The prices are in ${answer.currency}, and this basket is in ${currency}`
    );
  return answer;
}
