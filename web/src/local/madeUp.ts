/** For tests: the wealth-runner with made-up programs and addresses. Never the network, never Claude. */
import type { Ended } from './programs';
import { NoAnswer } from './net';

interface Made {
  /** what a price script gives */
  script?: (script: string) => object;
  /** Claude's answer. An error: it did not run */
  claude?: (system: string, prompt: string) => unknown;
  /** what Yahoo says to a call of yahooCalls.ts */
  yahoo?: (x: Record<string, unknown>) => unknown;
}

/** For `vi.mocked(runner)`. Tests put `yahoo: x => runner('/yahoo', x)` in the place of yahooCalls.ts. */
export function madeUp(x: Made) {
  const said: (() => Promise<Ended | object>)[] = [];
  const ended = (stdout: object): Ended => ({
    code: 0,
    stdout: JSON.stringify(stdout),
    stderr: '',
    stopped: '',
  });
  return async (path: string, body?: object): Promise<unknown> => {
    if (path === '/run') {
      const { args, input } = body as { args: string[]; input: string };
      const system = args.find(a => a.startsWith('--system-prompt='));
      said.push(async () => {
        if (system === undefined) return ended(x.script?.(JSON.parse(input).script) ?? {});
        const answer = await x.claude!(system.slice('--system-prompt='.length), input);
        if (answer instanceof Error) return { state: 'failed', error: answer.message };
        const modelUsage = { helper: { webSearchRequests: 1 } };
        return ended({ structured_output: answer, modelUsage });
      });
      return { job: String(said.length - 1) };
    }
    if (path.startsWith('/run/')) return { state: 'done', ...(await said[+path.slice(5)]()) };
    if (path === '/yahoo' && x.yahoo) return x.yahoo(body as Record<string, unknown>);
    throw new NoAnswer(`Not made up: ${path}`);
  };
}
