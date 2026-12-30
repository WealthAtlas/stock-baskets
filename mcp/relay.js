/**
 * The way from a tool to the open page: a socket on this Mac that the page connects to. It knows nothing of baskets. Both ends
 * prove that they know the code, because a price script may use the network and could play either of them.
 *
 * The port is taken by the first call and given back after a pause, so that a session that doesn't use the tools, or no longer,
 * keeps no other from them.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocketServer } from 'ws';

/** What the page is told when it is closed out; the same in web/src/local/bridge.ts. */
const REFUSED = 4001;
const BUSY = 4002;

export const prove = (token, ...parts) =>
  createHmac('sha256', token).update(parts.join(':')).digest('hex');

function same(given, expected) {
  const a = Buffer.from(String(given));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createRelay({
  port,
  token,
  origins,
  pause = 120_000,
  patience = 20_000,
  timeout = 180_000,
}) {
  /** the open socket server, or the promise of it */
  let listening;
  let closing;
  let page;
  let wrongCode = false;
  let nextId = 1;
  let resting;
  const waiting = new Map();
  /** calls that wait for the page to connect */
  let arrivals = [];

  function listen() {
    listening ??= Promise.resolve(closing).then(
      () =>
        new Promise((resolve, reject) => {
          const server = new WebSocketServer({
            host: '127.0.0.1',
            port,
            maxPayload: 64 * 1024 * 1024,
            verifyClient: ({ origin }) => origins.includes(origin),
          });
          server.on('connection', welcome);
          server.once('listening', () => resolve(server));
          server.once('error', error => {
            listening = undefined;
            reject(
              new Error(
                error.code === 'EADDRINUSE'
                  ? 'Another Claude session is using the Stock Baskets page. Close it, or wait 2 minutes after its last question. Nothing was done'
                  : `The port ${port} can't be used: ${error.message}`
              )
            );
          });
        })
    );
    return listening;
  }

  function welcome(socket) {
    let nonces;
    socket.on('error', () => {});
    socket.on('close', () => {
      if (page !== socket) return;
      page = undefined;
      for (const { reject } of waiting.values()) {
        reject(
          new Error(
            'The page was closed before it answered. A change may have been saved: read the basket before trying again'
          )
        );
      }
      waiting.clear();
    });
    socket.on('message', data => {
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return socket.close(REFUSED);
      }
      if (page === socket) {
        waiting.get(message.id)?.resolve(message);
        return waiting.delete(message.id);
      }
      if (!nonces) {
        if (typeof message?.nonce !== 'string') return socket.close(REFUSED);
        nonces = [message.nonce, randomBytes(16).toString('hex')];
        return socket.send(
          JSON.stringify({
            nonce: nonces[1],
            proof: prove(token, 'server', ...nonces),
          })
        );
      }
      if (!same(message?.proof, prove(token, 'page', ...nonces))) {
        wrongCode = true;
        return socket.close(REFUSED);
      }
      // never in the place of the first: it may have other data
      if (page) return socket.close(BUSY);
      page = socket;
      wrongCode = false;
      socket.send(JSON.stringify({ ready: true }));
      for (const arrived of arrivals) arrived();
      arrivals = [];
    });
  }

  /** The page looks for this socket every 3 seconds. */
  async function pageOpen() {
    if (page) return;
    await new Promise(resolve => {
      const timer = setTimeout(resolve, patience);
      arrivals.push(() => (clearTimeout(timer), resolve()));
    });
    if (page) return;
    throw new Error(
      wrongCode
        ? 'The code in Settings, Claude Code of the Stock Baskets page is not the one in mcp/.token'
        : 'The Stock Baskets page is not connected. The user opens it at https://wealthatlas.github.io/stock-baskets/, and once puts the code from mcp/.token in Settings, Claude Code'
    );
  }

  function close() {
    clearTimeout(resting);
    const was = listening;
    listening = undefined; // a call that comes now takes the port again
    closing = (async () => {
      const server = await was?.catch(() => undefined);
      if (!server) return;
      for (const socket of server.clients) socket.terminate();
      await new Promise(resolve => server.close(resolve));
    })();
    return closing;
  }

  let active = 0;
  return {
    /** What the page answers: `{result}`, or `{error}` with `missing` when a buy lacks cash. */
    async call(request) {
      clearTimeout(resting);
      active++;
      try {
        await listen();
        await pageOpen();
        const id = nextId++;
        return await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            waiting.delete(id);
            reject(
              new Error(
                'The page did not answer in time. A change may have been saved: read the basket before trying again'
              )
            );
          }, timeout);
          waiting.set(id, {
            resolve: x => (clearTimeout(timer), resolve(x)),
            reject: x => (clearTimeout(timer), reject(x)),
          });
          page.send(JSON.stringify({ id, ...request }));
        });
      } finally {
        if (!--active) resting = setTimeout(() => void close(), pause);
      }
    },
    close,
    port: async () => (await listen()).address().port,
  };
}
