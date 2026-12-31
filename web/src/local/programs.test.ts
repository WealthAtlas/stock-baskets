/** What the page has the runner do: scripts in a locked Node, really run here; Claude's arguments and answers; Yahoo's session. */
import { execFile } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { argumentsFor, read } from './claude';
import { runner } from './net';
import type { Program } from './programs';
import { start } from './scripts';
import { yahoo } from './yahooCalls';

vi.mock('./net', async original => ({ ...(await original<object>()), runner: vi.fn() }));

// --- price scripts

const onMac = process.platform === 'darwin';
/** As the runner does it. Only a Mac has the sandbox: elsewhere (the CI) just the Node inside it. */
function reallyRun() {
  let ended: Promise<object>;
  vi.mocked(runner).mockImplementation(async (path, body) => {
    if (path !== '/run') return ended;
    const { program, args, input, timeout, env } = body as Program;
    expect(program).toBe('/usr/bin/sandbox-exec');
    const what: [string, string[]] = onMac
      ? [program, args]
      : [process.execPath, args.slice(args.indexOf('node') + 1)];
    ended = new Promise(resolve => {
      const how = { env, timeout, killSignal: 'SIGKILL' as const };
      const child = execFile(...what, how, (e, stdout, stderr) =>
        resolve({ state: 'done', stdout, stderr, stopped: e?.killed ? 'time' : '' })
      );
      child.stdin!.end(input);
    });
    return { job: '1' };
  });
}
const go = (script: string, timeout?: number) => start(script, '2026-12-01', '2026-12-29', timeout);
const given = (text: string) => `exports.getValue = async () => (${text})`;

test('a script answers with prices, or with one value for the last day', async () => {
  reallyRun();
  const prices = 'exports.getPrices = async (from, to) => ({ prices: { [to]: 2 } })';
  expect(await go(prices)).toEqual({ ok: { prices: { '2026-12-29': 2 } } });
  expect(await go(given('3'))).toEqual({ ok: { prices: { '2026-12-29': 3 } } });
});

test('a script reads no files, starts no programs and sees no settings', async () => {
  reallyRun();
  const file = `(await import('node:fs')).readFileSync('/etc/hosts', 'utf8').length`;
  const program = `(await import('node:child_process')).execSync('ls').length`;
  for (const x of [file, program])
    expect((await go(given(x))).error).toMatch(/restricted|permission/i);
  const env = await go(given('Object.keys(process.env).join()'));
  expect(JSON.stringify(env)).not.toMatch(/HOME|PATH|\bUSER\b/);
});

test.runIf(onMac)(
  'a script reaches no program on this Mac, by a port or a unix socket',
  async () => {
    reallyRun();
    const [port, unix] = [createServer(x => x.end()), createServer(x => x.end())];
    const path = join(tmpdir(), `baskets-${process.pid}.sock`);
    await new Promise<void>(resolve => port.listen(0, '127.0.0.1', resolve));
    await new Promise<void>(resolve => unix.listen(path, resolve));
    for (const where of [
      { host: '127.0.0.1', port: (port.address() as AddressInfo).port },
      { path },
    ]) {
      const { error } = await go(`exports.getValue = () => new Promise((resolve, reject) =>
      process.getBuiltinModule('node:net').connect(${JSON.stringify(where)})
        .on('connect', () => resolve(1)).on('error', reject))`);
      expect(error).toContain('EPERM');
    }
    port.close();
    unix.close();
  }
);

test('a script that is wrong or never ends gives an error', async () => {
  reallyRun();
  expect((await go('nonsense(')).error).toBeTruthy();
  expect((await go('exports.x = 1')).error).toContain('getPrices or exports.getValue');
  expect((await go('for (;;) {}', 500)).error).toBe('The script did not finish in 0.5 seconds');
});

// --- Claude

test('Claude gets web search or no tool at all, and nothing of the user', () => {
  const x = { prompt: 'Hi', system: '-s', schema: { type: 'object' }, search: false };
  const how = { model: 'claude-x', effort: 'low' };
  const args = argumentsFor(x, how);
  expect(args[args.indexOf('--tools') + 1]).toBe('');
  expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
  expect(args).not.toContain('--allowedTools');
  expect(args).toEqual(
    expect.arrayContaining(['--strict-mcp-config', '--no-session-persistence', 'dontAsk'])
  );
  expect(args).toContain('--system-prompt=-s');
  const searching = argumentsFor({ ...x, search: true }, how);
  expect(searching[searching.indexOf('--allowedTools') + 1]).toBe('WebSearch');
});

test('an answer comes with its searches, and a Claude that fails says why', () => {
  const said = (x: object, code = 0) =>
    read({ code, stdout: JSON.stringify(x), stderr: '', stopped: '' });
  const modelUsage = { a: { webSearchRequests: 2 }, b: {} };
  expect(said({ structured_output: { x: 1 }, modelUsage })).toEqual({
    answer: { x: 1 },
    searches: 2,
  });
  expect(() => said({ is_error: true, result: 'limit reached' }, 1)).toThrow('limit reached');
  expect(() => said({ result: 'hello' })).toThrow('not in the shape');
  expect(() => read({ code: 1, stdout: '', stderr: 'oh no', stopped: '' })).toThrow('oh no');
  expect(() => read({ code: null, stdout: '', stderr: '', stopped: 'time' })).toThrow('longer');
});

// --- Yahoo

interface Call {
  url: string;
  cache?: { key: string; refresh: boolean };
  headers: Record<string, string>;
}
const calls: Call[] = [];
let crumbs = 0;
/** `refuse`: how many figures get 401 first. */
function fakeYahoo(refuse = 0, status = 200) {
  vi.mocked(runner).mockImplementation(async (_, body) => {
    const x = body as Call;
    calls.push(x);
    const answer = (code: number, text: string, headers: string[][] = []) =>
      ({ status: code, text, headers }) as never;
    if (x.url.includes('fc.yahoo.com')) return answer(404, '', [['set-cookie', 'A=1; Path=/']]);
    if (x.url.includes('getcrumb')) return answer(200, `crumb${++crumbs}`);
    if (x.url.includes('crumb=') && refuse-- > 0) return answer(401, '');
    return answer(status, '{"fine":true}');
  });
}
beforeEach(() => void calls.splice(0));

test('prices need no session, figures share one, and one that ran out is made again once', async () => {
  fakeYahoo();
  vi.spyOn(Date, 'now').mockReturnValueOnce(86_402_000);
  await yahoo({ call: 'chart', symbol: 'M&M.NS', days: 1 });
  expect(calls.map(x => x.url)).toEqual([
    'https://query1.finance.yahoo.com/v8/finance/chart/M%26M.NS?period1=2&period2=86402&interval=1d&events=div%2Csplit',
  ]);
  await Promise.all(['AAPL', 'VOD.L'].map(symbol => yahoo({ call: 'summary', symbol })));
  expect(calls.filter(x => x.url.includes('getcrumb'))).toHaveLength(1);
  expect(calls.at(-1)!.headers.cookie).toBe('A=1');
  fakeYahoo(1);
  expect(await yahoo({ call: 'summary', symbol: 'AAPL' })).toEqual({ fine: true });
  expect(calls.at(-1)!.url).toContain('crumb=crumb2');
  fakeYahoo(9);
  await expect(yahoo({ call: 'summary', symbol: 'AAPL' })).rejects.toThrow('answered 401');
});

test('a symbol that Yahoo does not know, and a refusal, are told apart', async () => {
  const x = { call: 'chart', symbol: 'X', days: 1 } as const;
  fakeYahoo(0, 404);
  await expect(yahoo(x)).rejects.toMatchObject({ status: 404 });
  fakeYahoo(0, 429);
  await expect(yahoo(x)).rejects.toThrow('answered 429');
});

test('what is kept has a name of its own for each question, the same in another session', async () => {
  const query = (gt: number) => ({ operator: 'gt', operands: ['pe', gt] });
  const questions = [
    { call: 'chart', symbol: 'A', days: 7 },
    { call: 'chart', symbol: 'A', days: 365 },
    { call: 'chart', symbol: 'B', days: 7 },
    { call: 'summary', symbol: 'A' },
    { call: 'screen', query: query(1), offset: 0, size: 250 },
    { call: 'screen', query: query(2), offset: 0, size: 250 },
    { call: 'screen', query: query(1), offset: 250, size: 250 },
  ] as const;
  const keys = async () => {
    calls.splice(0);
    for (const x of questions) await yahoo(x);
    return calls.flatMap(x => x.cache?.key ?? []);
  };
  fakeYahoo();
  const first = await keys();
  expect(new Set(first).size).toBe(questions.length);
  fakeYahoo(1); // a new session
  expect(new Set(await keys())).toEqual(new Set(first));
  calls.splice(0);
  await yahoo({ call: 'quote', symbols: ['A'] });
  expect(calls[0].cache).toBeUndefined();
});

test('an answer that is no JSON is asked for again, past what is kept', async () => {
  vi.mocked(runner).mockImplementation(async (_, body) => {
    const x = body as Call;
    return {
      status: 200,
      headers: [],
      text: x.cache?.refresh ? '{"fine":true}' : '<html>',
    } as never;
  });
  expect(await yahoo({ call: 'chart', symbol: 'A', days: 7 })).toEqual({ fine: true });
});
