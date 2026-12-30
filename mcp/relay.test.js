import assert from 'node:assert/strict';
import { test } from 'node:test';
import WebSocket from 'ws';
import { createRelay, prove } from './relay.js';

const ORIGIN = 'http://127.0.0.1:8770';
const options = { port: 0, token: 'secret', origins: [ORIGIN], patience: 100 };

/** Plays the page: connects, proves the code and answers with `reply`. */
function page(
  port,
  { token = 'secret', origin = ORIGIN, reply = () => ({ result: 'fine' }) } = {}
) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`, { origin });
  const ready = new Promise((resolve, reject) => {
    socket.on('open', () => socket.send(JSON.stringify({ nonce: 'mine' })));
    socket.on('error', reject);
    socket.on('close', code => reject(new Error(`closed ${code}`)));
    socket.on('message', data => {
      const x = JSON.parse(data);
      if (x.ready) return resolve();
      const answer = x.proof
        ? { proof: prove(token, 'page', 'mine', x.nonce) }
        : { id: x.id, ...reply(x) };
      socket.send(JSON.stringify(answer));
    });
  });
  ready.catch(() => {});
  return { socket, ready };
}
function relayOf(t, more = {}) {
  const relay = createRelay({ ...options, ...more });
  t.after(() => relay.close());
  return relay;
}

test('a call waits for the page, and gets its answer', async t => {
  const relay = relayOf(t, { patience: 2000 });
  const asked = relay.call({ method: 'GET', path: '/baskets' });
  await page(await relay.port(), { reply: x => ({ result: `${x.method} ${x.path}` }) }).ready;
  assert.equal((await asked).result, 'GET /baskets');
});

test('another origin and a wrong code are refused', async t => {
  const relay = relayOf(t);
  const port = await relay.port();
  await assert.rejects(page(port, { origin: 'https://evil.example' }).ready, /401/);
  await assert.rejects(relay.call({}), /not connected/);
  await assert.rejects(page(port, { token: 'guess' }).ready, /closed 4001/);
  await assert.rejects(relay.call({}), /not the one in mcp\/\.token/);
});

test('a second page never takes the place of the first', async t => {
  const relay = relayOf(t);
  const port = await relay.port();
  await page(port, { reply: () => ({ result: 'first' }) }).ready;
  await assert.rejects(page(port, { reply: () => ({ result: 'second' }) }).ready, /closed 4002/);
  assert.equal((await relay.call({})).result, 'first');
});

test('a page closed before it answered says that a change may be saved', async t => {
  const relay = relayOf(t);
  const { socket, ready } = page(await relay.port(), { reply: () => socket.terminate() });
  await ready;
  await assert.rejects(relay.call({}), /may have been saved/);
});

test('a session that is done gives the port to the next', async t => {
  const first = relayOf(t, { pause: 50 });
  const port = await first.port();
  const second = relayOf(t, { port });
  await page(port).ready;
  await first.call({});
  await assert.rejects(second.call({}), /Another Claude session/);
  await new Promise(resolve => setTimeout(resolve, 150));
  await assert.rejects(second.call({}), /not connected/); // it has the port now
});
