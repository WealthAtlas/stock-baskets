/** Errors in the pages, for the Logs page. */
interface Problem {
  at: string;
  text: string;
  detail: string;
}

let waiting: Problem[] = [];
let sending = false;

/** Kept in the page until it is saved. The same problem is kept once: polling repeats it. */
export function logProblem(text: string, detail = '') {
  if (waiting.length < 200 && !waiting.some(x => x.text === text))
    waiting.push({ at: new Date().toISOString(), text, detail });
}

/** Called at each question of a page, so what could not be saved is tried again. */
export async function sendProblems() {
  if (sending || waiting.length === 0) return;
  sending = true;
  const rows = waiting;
  try {
    const { answer } = await import('./local/routes');
    await answer('POST', '/logs', rows);
    waiting = waiting.filter(x => !rows.includes(x));
  } catch {
    /* they stay, for the next time */
  } finally {
    sending = false;
  }
}
