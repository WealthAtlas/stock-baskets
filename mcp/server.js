/** Claude's tools for the baskets, started by .mcp.json. They work on the data of the open page. */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createRelay } from './relay.js';
import { INSTRUCTIONS, register } from './tools.js';

console.log = console.error; // stdout carries the protocol

const file = fileURLToPath(new URL('.token', import.meta.url));
if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });

const relay = createRelay({
  port: 47616,
  token: readFileSync(file, 'utf8').trim(),
  origins: ['https://wealthatlas.github.io', 'http://127.0.0.1:8770'],
});
const server = new McpServer({ name: 'baskets', version: '1.0.0' }, { instructions: INSTRUCTIONS });
register(server, relay);
await server.connect(new StdioServerTransport());
process.stdin.on('end', () => void relay.close().then(() => process.exit(0)));
