/** Puts a question to Claude: the Claude Code CLI, run by the wealth-runner, with web search as its only tool. */
import type { Ask } from '../advisor/model';
import { Refused } from '../business/changes';
import { ONLY_NOW, type Run } from './jobs';
import { note } from './logs';
import { runner } from './net';
import { result, type Ended } from './programs';
import { saveSetting, setting } from './store';

export const MODELS = [
  'claude-opus-5-6',
  'claude-sonnet-5-6',
  'claude-haiku-5-5',
  'claude-fable-5-2',
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** What runs Claude, until the user sets another. It names its provider: `claude-personal` alone uses the last one. */
const USUAL = 'claude-personal --provider anthropic';
const TIMEOUT = 300_000;
const MAX_TURNS = 10; // searches and thinking per question
const HOUR = 3_600_000;
/** Questions an hour, against a fault that asks for ever: a scan asks about 25. */
const AN_HOUR = 100;
/** when, in the last hour */
export const asked: number[] = [];

export interface Settings {
  /** what runs Claude Code, with its own arguments */
  command: string;
  model: string;
  effort: string;
}
export const settings = async (): Promise<Settings> => ({
  command: ((await setting('command')) as string | null) || USUAL,
  model: ((await setting('model')) as string | null) ?? 'claude-opus-5-6',
  effort: ((await setting('effort')) as string | null) ?? 'low',
});
export async function saveSettings({ command, model, effort }: Settings): Promise<void> {
  if (!/^[A-Za-z0-9][\w.[\]-]*$/.test(model)) throw new Refused('model: there is no such model');
  if (!EFFORTS.includes(effort)) throw new Refused(`effort: ${EFFORTS.join(', ')}`);
  if (!command.trim() || /[\r\n\0]/.test(command))
    throw new Refused('command: write what runs Claude');
  await saveSetting('command', command.trim());
  await saveSetting('model', model);
  await saveSetting('effort', effort);
}

/** Opens Claude Code in a terminal on a basket. */
export async function discuss(id: number): Promise<void> {
  const { command } = await settings();
  const prompt = `/basket-review basket ${id}`;
  await runner('/open', {
    title: 'basket-review',
    folder: 'stock-baskets', // beside the runner's own
    command: `${command} '${prompt}'`,
  });
}

export async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
}

type Said = Awaited<ReturnType<Ask>>;
type Question = Parameters<Ask>[0];

/** On the user's subscription, with web search or no tool at all: no settings, hooks, plugins or MCP servers, no saved session. */
export function argumentsFor(x: Question, { model, effort }: Omit<Settings, 'command'>): string[] {
  const tools = x.search ? 'WebSearch' : '';
  return [
    ...['-p', '--output-format', 'json', '--model', model, '--effort', effort],
    `--system-prompt=${x.system}`, // with "=", so that a text that starts with a dash stays a value
    ...['--json-schema', JSON.stringify(x.schema), '--tools', tools],
    ...(tools ? ['--allowedTools', tools] : []),
    ...['--permission-mode', 'dontAsk', '--setting-sources', '', '--strict-mcp-config'],
    ...['--no-session-persistence', '--max-turns', String(MAX_TURNS)],
  ];
}

/** What the CLI said: the answer in the shape of the schema, and how many web searches it took. */
export function read({ code, stdout, stderr, stopped }: Ended): Said {
  if (stopped === 'time') throw new Error(`Claude took longer than ${TIMEOUT / 1000} seconds`);
  let said;
  try {
    said = JSON.parse(stdout);
  } catch {
    throw new Error(`Claude failed: ${(stderr || stdout).trim().slice(-300)}`);
  }
  if (code || said.is_error)
    throw new Error(
      `Claude failed: ${String(said.result || stderr)
        .trim()
        .slice(-300)}`
    );
  const answer = said.structured_output;
  if (typeof answer !== 'object' || !answer)
    throw new Error("Claude's answer was not in the shape asked for");
  // the CLI searches through a helper model: only its own count per model has those
  const models = Object.values(said.modelUsage ?? {}) as { webSearchRequests?: number }[];
  return { answer, searches: models.reduce((sum, x) => sum + (x.webSearchRequests || 0), 0) };
}

async function askCli(
  run: Pick<Run, 'once' | 'forget'>,
  key: string,
  x: Question,
  { command, ...how }: Settings
): Promise<Said> {
  while (asked[0] < Date.now() - HOUR) asked.shift();
  if (asked.length >= AN_HOUR)
    throw new Error(`Claude was asked ${AN_HOUR} times in the last hour`);
  asked.push(Date.now());
  const [program, ...own] = command.split(/\s+/);
  const args = [...own, ...argumentsFor(x, how)];
  return read(await result(run, key, { program, args, input: x.prompt, timeout: TIMEOUT }));
}

/** How questions are asked in a job. All of a job's go out at once: the runner lets a few run side by side. */
export const asker =
  (run: Pick<Run, 'once' | 'forget'> = ONLY_NOW): Ask =>
  async x => {
    const how = await settings();
    const key = await sha256(JSON.stringify({ ...x, ...how }));
    const start = performance.now();
    const about = `${how.model}, ${how.effort}: ${x.prompt.split('\n')[0].slice(0, 80)}`;
    const request = `${x.system}\n\n${x.prompt}`;
    try {
      const said = await run.once(`said ${key}`, () => askCli(run, key, x, how));
      void note('Claude', about, { ms: performance.now() - start, request, response: said.answer });
      return said;
    } catch (e) {
      const text = `${about}: failed, ${(e as Error).message}`;
      void note('Claude', text, { level: 'WARNING', ms: performance.now() - start, request });
      throw e;
    }
  };

/** One short question with the saved settings: is Claude there, and signed in? */
export async function attempt(): Promise<{ seconds: number }> {
  const start = performance.now();
  const schema = {
    type: 'object',
    required: ['ready'],
    properties: { ready: { type: 'boolean' } },
  };
  const prompt = 'Answer that you are ready.';
  await asker()({ prompt, system: 'You answer a test.', schema, search: false });
  return { seconds: Math.round((performance.now() - start) / 1000) };
}
