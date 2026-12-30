// How ops/compare.py and ops/compare_routes.py compare an answer of Python with one of TypeScript.

/** As JSON would give it: Python wrote its answer so. */
export const plain = x =>
  x instanceof Map
    ? Object.fromEntries([...x].map(([k, v]) => [k, plain(v)]))
    : Array.isArray(x)
      ? x.map(plain)
      : x && typeof x === 'object'
        ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plain(v)]))
        : (x ?? null);

let numbers = 0;
export const count = () => numbers;

/** Where two answers differ, or null. A rounding rest is no difference: of 250,000 less 250,000 it is about 0.00000001. */
export function differs(a, b, at = '') {
  if (typeof a === 'number' && typeof b === 'number') {
    numbers++;
    return Math.abs(a - b) <= Math.max(1e-7, 1e-9 * Math.abs(a))
      ? null
      : `${at}: Python ${a}, TypeScript ${b}`;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) return `${at}: not the same kind`;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a) || !(k in b)) return `${at}.${k}: only in ${k in a ? 'Python' : 'TypeScript'}`;
      const found = differs(a[k], b[k], `${at}.${k}`);
      if (found) return found;
    }
    return null;
  }
  return a === b ? null : `${at}: Python ${JSON.stringify(a)}, TypeScript ${JSON.stringify(b)}`;
}
