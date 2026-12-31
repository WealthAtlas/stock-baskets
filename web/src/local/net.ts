/**
 * What the page calls outside itself: the wealth-runner on this Mac, which runs programs, calls addresses and saves to the disk as
 * it is told. It asks for a code, because it does anything for who has it.
 */
import { Refused } from '../business/changes';

const RUNNER = 'http://127.0.0.1:8771';
/** In this browser only: never in a backup, or in the hands of a price script. */
const CODE = 'runner-code';
const REFUSED = 'runner-refused';

/** The runner, or who it asked, said no or can't be reached. The text is for the user. */
export class NoAnswer extends Error {
  /** `status`: what was answered; none when it was not reached. */
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

async function send<T>(path: string, code: string, body?: object): Promise<T> {
  let r: Response;
  try {
    r = await fetch(RUNNER + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${code}`,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new NoAnswer(
      'The runner on this Mac is not reachable. Start it with wealth-runner/install.sh'
    );
  }
  const answer = (await r.json()) as T & { error?: string };
  if (!r.ok) throw new NoAnswer(answer.error ?? `The runner answered ${r.status}`, r.status);
  return answer;
}

export async function runner<T>(path: string, body?: object): Promise<T> {
  const code = localStorage.getItem(CODE);
  if (!code)
    throw new NoAnswer(
      'This needs a device with the wealth-runner. There, put its access key in Settings → Runner',
      401
    );
  try {
    return await send<T>(path, code, body);
  } catch (e) {
    // a late answer to an earlier code says nothing about the one that is here now
    if (e instanceof NoAnswer && e.status === 401 && localStorage.getItem(CODE) === code)
      localStorage.setItem(REFUSED, 'yes');
    throw e;
  }
}

/** `refused`: the code that is there is not the right one. */
export const codeState = () => ({
  on: Boolean(localStorage.getItem(CODE)),
  refused: Boolean(localStorage.getItem(REFUSED)),
});

/** Tried first. '' takes it out. */
export async function saveCode(typed: string): Promise<void> {
  const code = typed.trim();
  if (/[^\x21-\x7e]/.test(code)) throw new Refused('That is not the access key');
  if (code) await send('/check', code);
  localStorage.setItem(CODE, code);
  localStorage.removeItem(REFUSED);
}
