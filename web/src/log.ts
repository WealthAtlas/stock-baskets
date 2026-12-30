/** Problems the app behind the pages cannot see: errors in the page, and requests that never reached it. */
interface Problem {
  at: string;
  text: string;
  detail: string;
}

let waiting: Problem[] = [];
let sending = false;

/** Kept in the page until the app takes it. The same problem is kept once: polling repeats it. */
export function logProblem(text: string, detail = '') {
  if (waiting.length < 200 && !waiting.some(x => x.text === text))
    waiting.push({ at: new Date().toISOString(), text, detail });
}

/** Called after each answer from the app, so what waited goes out as soon as it is back. */
export async function sendProblems() {
  if (sending || waiting.length === 0) return;
  sending = true;
  const rows = waiting;
  try {
    if (import.meta.env.MODE === 'standalone') {
      const { answer } = await import('./local/routes');
      await answer('POST', '/logs', rows);
      waiting = waiting.filter(x => !rows.includes(x));
      return;
    }
    const r = await fetch('/api/logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Baskets': '1' },
      body: JSON.stringify(rows),
    });
    if (r.ok) waiting = waiting.filter(x => !rows.includes(x));
  } catch {
    /* still down: they stay */
  } finally {
    sending = false;
  }
}
