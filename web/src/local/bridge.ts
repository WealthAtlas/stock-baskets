/**
 * Claude Code at the page: its tools (mcp/) ask the same routes as the pages, over a socket on this Mac. Nothing is answered before
 * the other end has shown that it knows the code from mcp/.token: a price script may use the network and could listen there.
 */
import { note } from './logs';
import { answer, Failed } from './routes';

const RELAY = 'ws://127.0.0.1:47616';
/** Of this browser, and not in the database: a restored backup must not end it. */
const CODE = 'claude-code.code';
const SAID = 'claude-code.said';
/** How mcp/relay.js closes when the code is wrong. */
const REFUSED = 4001;
/** What the tools use. The topic of the phone, backups and logs are not for them. */
const OPEN = /^\/(baskets(\/|$)|stocks\?|figures\?|templates\?|scripts\/try$)/;

const read = (key: string) => localStorage.getItem(key) ?? '';

/** For the Settings page, which can be in another tab than the socket. `said`: when Claude was last connected, or 'refused'. */
export const state = () => ({ on: Boolean(read(CODE)), said: read(SAID) });

export function save(code: string): void {
  localStorage.setItem(CODE, code.trim());
  localStorage.setItem(SAID, '');
}

/** Knows the code, without sending it. The same in mcp/relay.js. */
async function prove(code: string, ...parts: string[]): Promise<string> {
  const bytes = (x: string) => new TextEncoder().encode(x);
  const how = { name: 'HMAC', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('raw', bytes(code), how, false, ['sign']);
  const signed = await crypto.subtle.sign('HMAC', key, bytes(parts.join(':')));
  return Array.from(new Uint8Array(signed), x => x.toString(16).padStart(2, '0')).join('');
}

async function reply(x: { id: number; method: string; path: string; body?: unknown }) {
  try {
    if (!OPEN.test(x.path)) throw new Failed(`Claude can't use ${x.path}`);
    return { id: x.id, result: await answer(x.method, x.path, x.body, 'Claude') };
  } catch (e) {
    const { message, missing } = e as Failed;
    return { id: x.id, error: message, missing };
  }
}

function connect(code: string, ended: () => void): WebSocket {
  const socket = new WebSocket(RELAY);
  const mine = crypto.randomUUID();
  let trusted = false;
  const refuse = () => {
    localStorage.setItem(SAID, 'refused');
    socket.close();
  };
  socket.onopen = () => socket.send(JSON.stringify({ nonce: mine }));
  socket.onclose = e => {
    if (e.code === REFUSED) localStorage.setItem(SAID, 'refused');
    ended();
  };
  const hear = async (text: string) => {
    const x = JSON.parse(text);
    if (trusted && x.ready) return localStorage.setItem(SAID, new Date().toISOString());
    if (trusted) return socket.send(JSON.stringify(await reply(x)));
    const theirs = String(x.nonce);
    if (x.proof !== (await prove(code, 'server', mine, theirs))) return refuse();
    trusted = true;
    socket.send(JSON.stringify({ proof: await prove(code, 'page', mine, theirs) }));
  };
  socket.onmessage = e =>
    void hear(String(e.data)).catch((x: Error) =>
      note('Claude', `The answer to Claude Code failed: ${x.message}`, { level: 'ERROR' })
    );
  return socket;
}

/** Looks every 3 seconds whether Claude Code listens. */
export function startBridge(): void {
  let now: { code: string; socket: WebSocket } | null = null;
  const look = () => {
    const code = read(CODE);
    if (now && now.code !== code) now.socket.close(); // turned off, or another code
    if (now || !code || read(SAID) === 'refused') return;
    now = { code, socket: connect(code, () => (now = null)) };
  };
  // the browser slows the timers of a page behind the terminal down to one a minute, but not those of a worker
  const clock = new Blob(['setInterval(() => postMessage(0), 3000)'], { type: 'text/javascript' });
  new Worker(URL.createObjectURL(clock)).onmessage = look;
}
