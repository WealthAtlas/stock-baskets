/** Puts a question to Claude through the wealth-runner, which runs the Claude Code CLI with web search as its only tool. */
import type { Ask } from '../advisor/model';
import { Refused } from '../business/changes';
import { ONLY_NOW, type Run } from './jobs';
import { note } from './logs';
import { NoAnswer, runner } from './net';
import { saveSetting, setting } from './store';

export const MODELS = [
  'claude-opus-5-6',
  'claude-sonnet-5-6',
  'claude-haiku-5-5',
  'claude-fable-5-2',
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const LOOK = 3_000;
/** Looks in a row at which the runner may be out of reach: it is being started again, or the Mac just woke up. */
const PATIENCE = 10;

export interface Settings {
  model: string;
  effort: string;
}
export const settings = async (): Promise<Settings> => ({
  model: ((await setting('model')) as string | null) ?? 'claude-opus-5-6',
  effort: ((await setting('effort')) as string | null) ?? 'low',
});
export async function saveSettings({ model, effort }: Settings): Promise<void> {
  if (!/^[A-Za-z0-9][\w.[\]-]*$/.test(model)) throw new Refused('model: there is no such model');
  if (!EFFORTS.includes(effort)) throw new Refused(`effort: ${EFFORTS.join(', ')}`);
  await saveSetting('model', model);
  await saveSetting('effort', effort);
}

export async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
}

type Said = Awaited<ReturnType<Ask>>;
type State = { state: 'running' } | { state: 'failed'; error: string } | ({ state: 'done' } & Said);

/** How questions are asked in a job. All of a job's go out at once: the runner lets a few run side by side. */
export const asker =
  (run: Pick<Run, 'once' | 'forget'> = ONLY_NOW): Ask =>
  async x => {
    const how = await settings();
    const question = { ...x, ...how };
    const key = await sha256(JSON.stringify(question));
    const start = performance.now();
    const about = `${how.model}, ${how.effort}: ${x.prompt.split('\n')[0].slice(0, 80)}`;
    const request = `${x.system}\n\n${x.prompt}`;
    try {
      const said = await run.once(`said ${key}`, () => wait(run, key, question));
      void note('Claude', about, { ms: performance.now() - start, request, response: said.answer });
      return said;
    } catch (e) {
      const text = `${about}: failed, ${(e as Error).message}`;
      void note('Claude', text, { level: 'WARNING', ms: performance.now() - start, request });
      throw e;
    }
  };

async function wait(
  run: Pick<Run, 'once' | 'forget'>,
  key: string,
  question: object
): Promise<Said> {
  const number = () =>
    run.once(`asked ${key}`, async () => (await runner<{ job: string }>('/ask', question)).job);
  let job = await number();
  let lost = 0;
  for (let failed = 0; ;) {
    try {
      const x = await runner<State>(`/ask/${job}`);
      if (x.state === 'done') return { answer: x.answer, searches: x.searches };
      if (x.state === 'failed') throw new Error(x.error);
      failed = 0;
    } catch (e) {
      if (!(e instanceof NoAnswer)) throw e;
      if (e.status === 404 && !lost++) {
        // the runner was started again, or the page was closed for over an hour
        await run.forget(`asked ${key}`);
        job = await number();
        continue;
      }
      if (e.status !== undefined || ++failed >= PATIENCE) throw e;
    }
    await new Promise(resolve => setTimeout(resolve, LOOK));
  }
}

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
