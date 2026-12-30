/** What the page calls outside itself: the wealth-runner on this Mac, and ntfy for the phone. */

const RUNNER = 'http://127.0.0.1:8771';

/** The runner, or who it asked, said no or can't be reached. The text is for the user. */
export class NoAnswer extends Error {
  /** `status`: what the runner answered; none when it was not reached. */
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

export async function runner<T>(path: string, body?: object): Promise<T> {
  let r: Response;
  try {
    r = await fetch(
      RUNNER + path,
      body && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    );
  } catch {
    throw new NoAnswer(
      'The runner on this Mac is not reachable. Start it with wealth-runner/install.sh'
    );
  }
  const answer = (await r.json()) as T & { error?: string };
  if (!r.ok) throw new NoAnswer(answer.error ?? `The runner answered ${r.status}`, r.status);
  return answer;
}

/** The topic is in the body and not in the address. */
export async function ntfy(topic: string, title: string, message: string): Promise<void> {
  let r: Response;
  try {
    r = await fetch('https://ntfy.sh/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic, title, message }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new NoAnswer(`ntfy did not take the message: ${(e as Error).message}`);
  }
  if (!r.ok) throw new NoAnswer(`ntfy did not take the message: it answered ${r.status}`);
}
