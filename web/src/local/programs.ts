/** Runs a program on this Mac through the wealth-runner and waits for what it says. */
import type { Run } from './jobs';
import { NoAnswer, runner } from './net';

export interface Program {
  /** a name, or its whole path. An alias doesn't work */
  program: string;
  /** given as they are: there is no shell */
  args: string[];
  input: string;
  /** in ms */
  timeout: number;
  /** only these; left out, the usual ones without any key */
  env?: Record<string, string>;
}
export interface Ended {
  code: number | null;
  stdout: string;
  stderr: string;
  stopped: '' | 'time' | 'size';
}
type State =
  { state: 'running' } | { state: 'failed'; error: string } | ({ state: 'done' } & Ended);

const [FIRST_LOOK, LAST_LOOK] = [150, 3_000];
/** Looks in a row at which the runner may be out of reach: it is being started again, or the Mac just woke up. */
const PATIENCE = 10;

/** `key`: under which the job remembers that it was started, to go on waiting for it after the page was closed. */
export async function result(
  run: Pick<Run, 'once' | 'forget'>,
  key: string,
  x: Program
): Promise<Ended> {
  const number = () =>
    run.once(`asked ${key}`, async () => (await runner<{ job: string }>('/run', x)).job);
  let job = await number();
  let lost = 0;
  let look = FIRST_LOOK;
  for (let failed = 0; ;) {
    try {
      const said = await runner<State>(`/run/${job}`);
      if (said.state === 'done') return said;
      if (said.state === 'failed') throw new Error(said.error);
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
    await new Promise(resolve => setTimeout(resolve, look));
    look = Math.min(look * 1.5, LAST_LOOK);
  }
}
