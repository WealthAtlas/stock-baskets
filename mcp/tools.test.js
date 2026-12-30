import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { register } from './tools.js';

const tools = new Map();
let answer;
const asked = [];
register(
  { registerTool: (name, about, run) => tools.set(name, { ...about, run }) },
  { call: async x => (asked.push(x), answer) }
);
const use = async (name, input) => {
  asked.length = 0;
  const { inputSchema, run } = tools.get(name);
  return JSON.parse((await run(inputSchema.parse(input))).content[0].text);
};

test('server.js parses', () => {
  execFileSync(process.execPath, ['--check', fileURLToPath(new URL('server.js', import.meta.url))]);
});

test('a tool that says it only reads sends only GET', async () => {
  const input = { basket_id: 1, symbol: 'A/B', name: 'a', currency: 'GBP' };
  answer = { result: { assets: [], others: [], markets: [], scan: null } };
  for (const [name, { annotations }] of tools) {
    if (!annotations.readOnlyHint) continue;
    await use(name, input);
    assert.deepEqual(new Set(asked.map(x => x.method)), new Set(['GET']), name);
  }
  await use('get_prices', input);
  assert.equal(asked.at(-1).path, '/baskets/1/assets/A%2FB/prices');
});

test('a buy without the cash asks the user first', async () => {
  answer = { error: 'Not enough cash', missing: 600 };
  const buy = { basket_id: 1, kind: 'buy', day: '2026-12-30', symbol: 'A', quantity: 2, why: 'x' };
  await assert.rejects(use('record_trade', buy), /Missing: 600\. Nothing is saved\. Ask the user/);
  assert.equal(asked[0].body.add_capital, false);
});
