/**
 * All checks in one command, side by side, and only for what changed: `node ops/check.mjs`.
 *
 * What changed is compared with origin/main (`--base <ref>` for another), uncommitted work included. A part (GROUPS) whose files did
 * not change is not checked, nor is one that already passed exactly as it is now. The Stop hook (.claude/settings.json) runs this with
 * `--hook` when Claude finishes.
 *
 * The code that works out figures (MONEY) gets one more check: each changed line is broken on purpose (`+` to `-`, `<` to `<=`) and a
 * test must fail. A break that changes nothing real gets `// no mutate: <why>` on the line or the one above.
 */
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const STATE = join(REPO, '.check/state.json');
const GROUPS = { web: ['web/', 'configs/'], mcp: ['mcp/'] };
const ALL = ['ops/check.mjs']; // a change to the checks runs every check
const MONEY = ['web/src/business/growth.ts', 'web/src/business/changes.ts'];

const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 1e8 });
const at = file => join(REPO, file);
const names = text => text.split('\0').filter(Boolean);

/** Null when it passed, else what it said. */
const run = (cmd, args, cwd = REPO, timeout = 0) =>
  new Promise(resolve =>
    execFile(cmd, args, { cwd, timeout, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1e8 }, (error, out, err) =>
      resolve(error && ((out + err).trim().split('\n').slice(-60).join('\n') || String(error)))
    )
  );

const within = (group, file) => ALL.includes(file) || (GROUPS[group].some(p => file.startsWith(p)) && !file.endsWith('.md'));
const groupsOf = files => Object.keys(GROUPS).filter(g => files.some(f => within(g, f)));

function fingerprint(group) {
  const files = new Set(names(git('ls-files', '-co', '--exclude-standard', '-z')));
  const hash = createHash('sha256');
  for (const f of [...files].sort()) if (within(group, f) && existsSync(at(f))) hash.update(`${f}\0`).update(readFileSync(at(f)));
  return hash.digest('hex');
}

// --- deliberate breaks

function changedLines(base, file) {
  const all = readFileSync(at(file), 'utf8').split('\n').map((_, i) => i + 1);
  if (!git('ls-files', '--', file)) return new Set(all); // new, so not in a diff yet
  const out = new Set();
  for (const [, from, count] of git('diff', '-U0', '-w', base, '--', file).matchAll(/^@@ .*?\+(\d+)(?:,(\d+))? @@/gm))
    for (let i = 0; i < Number(count ?? 1); i++) out.add(Number(from) + i);
  return out;
}

/** Each break of these lines: where, what, and the whole broken file. */
function* breaks(text, lines) {
  const ts = createRequire(at('web/package.json'))('typescript');
  const K = ts.SyntaxKind;
  const pairs = [
    ['<', '<='], ['>', '>='], ['===', '!=='], ['&&', '||'], ['+', '-'], ['*', '/'], ['+=', '-='], ['*=', '/='],
  ];
  const swap = Object.fromEntries(pairs.flatMap(([a, b]) => [[a, b], [b, a]]));
  const source = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true);
  const rows = text.split('\n');
  const found = [];
  const visit = node => {
    // the words of a message, and types
    if (node.kind === K.TemplateExpression || ts.isTypeNode(node)) return;
    const add = (part, by) => {
      const start = part.getStart();
      const row = source.getLineAndCharacterOfPosition(start).line + 1;
      const [first, last] = [node.getStart(), node.getEnd()].map(p => source.getLineAndCharacterOfPosition(p).line);
      const excused = rows.slice(Math.max(0, first - 1), last + 1).some(x => /\/\/ no mutate: \S/.test(x));
      if (!lines.has(row) || excused) return;
      const broken = text.slice(0, start) + by + text.slice(part.getEnd());
      found.push({ row, what: `${node.getText().slice(0, 90)}  (${part.getText() || 'not'} -> ${by || 'nothing'})`, broken });
    };
    if (ts.isBinaryExpression(node)) {
      const sides = [node.left, node.right];
      const words = sides.some(x => ts.isStringLiteralLike(x) || x.kind === K.TemplateExpression) && node.operatorToken.kind === K.PlusToken;
      const rounding = /\b1e-\d+\b|\b(TINY|EPS\w*)\b/.test(node.getText()); // the allowance changes nothing
      const by = swap[node.operatorToken.getText()];
      if (by && !words && !rounding) add(node.operatorToken, by);
    } else if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) {
      const part = { getStart: () => node.getStart(), getEnd: () => node.operand.getStart(), getText: () => '!' };
      add(part, '');
    } else if (ts.isPropertyAccessExpression(node) && /^Math\.(min|max)$/.test(node.getText()))
      add(node.name, node.name.text === 'min' ? 'max' : 'min');
    ts.forEachChild(node, visit);
  };
  visit(source);
  yield* found;
}

async function mutation(base) {
  const jobs = MONEY.flatMap(file => [...breaks(readFileSync(at(file), 'utf8'), changedLines(base, file))].map(x => ({ file, ...x })));
  const tried = jobs.length;
  if (!tried) return { tried, said: null };
  const folder = mkdtempSync(join(tmpdir(), 'baskets-check-'));
  const left = [];
  const worker = async n => {
    const copy = join(folder, String(n));
    for (const f of names(git('ls-files', '-co', '--exclude-standard', '-z', 'web', 'configs')))
      if (existsSync(at(f))) cpSync(at(f), join(copy, f));
    symlinkSync(at('web/node_modules'), join(copy, 'web/node_modules'));
    const cli = at('web/node_modules/vitest/vitest.mjs');
    // an endless loop is noticed too
    const test = () => run(process.execPath, [cli, 'run', '--bail=1', 'src/business'], join(copy, 'web'), 30_000);
    const unbroken = await test();
    if (unbroken) throw new Error(`The tests fail in a copy of the project: ${unbroken}`);
    for (let x = jobs.shift(); x; x = jobs.shift()) {
      const good = readFileSync(at(x.file), 'utf8');
      writeFileSync(join(copy, x.file), x.broken);
      if (!(await test())) left.push(`${x.file}:${x.row}: ${x.what}`);
      writeFileSync(join(copy, x.file), good);
    }
  };
  try {
    // half the computer stays free
    const workers = Math.min(tried, 6, Math.max(2, Math.floor(availableParallelism() / 2)));
    await Promise.all(Array.from({ length: workers }, (_, n) => worker(n)));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const said =
    left.length &&
    `${left.length} of ${tried} deliberate breaks in changed code were not noticed by any test. Add or sharpen a test for the behaviour. ` +
      `Only when the break changes nothing real, put \`// no mutate: <why>\` above it.\n${left.slice(0, 30).join('\n')}`;
  return { tried, said: said || null };
}

// --- all of them

async function check(groups, base) {
  const jobs = {};
  if (groups.includes('web')) {
    for (const x of ['type-check', 'lint', 'format:check', 'test:run']) jobs[`web: ${x}`] = run('pnpm', ['--dir', 'web', 'run', x]);
    jobs['web: breaks'] = mutation(base);
  }
  if (groups.includes('mcp')) jobs['mcp: tests'] = run('pnpm', ['--dir', 'mcp', 'test']);
  const failed = {};
  let tried = 0;
  for (const [name, job] of Object.entries(jobs)) {
    let said = await job;
    if (name === 'web: breaks') ({ tried, said } = said);
    if (said) failed[name] = said;
  }
  // a break is only worth telling when the tests pass as they are
  if (failed['web: test:run']) delete failed['web: breaks'];
  return { failed, tried };
}

async function main() {
  const args = process.argv.slice(2);
  const hook = args.includes('--hook');
  const ref = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'origin/main';
  let base = ref;
  try {
    base = execFileSync('git', ['merge-base', 'HEAD', ref], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // no shared history, such as git's empty tree: compared with it directly
  }
  const files = [...names(git('diff', '--name-only', '--no-renames', '-z', base)), ...names(git('ls-files', '-o', '--exclude-standard', '-z'))];
  const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
  const { passed = {}, told = {} } = state;
  const groups = groupsOf(files).filter(g => args.includes('--base') || passed[g] !== fingerprint(g));
  if (!groups.length) {
    if (!hook) console.log('Nothing to check: no code changed, or it passed already');
    return 0;
  }
  // layout is not worth a round trip to Claude: it is put right in the changed files
  const layout = files.filter(f => /^web\/(src\/.*\.tsx?|[^/]*\.(ts|mjs))$/.test(f) && existsSync(at(f)));
  if (layout.length) await run('pnpm', ['--dir', 'web', 'exec', 'prettier', '--write', ...layout.map(f => f.slice(4))]);
  const now = Object.fromEntries(groups.map(g => [g, fingerprint(g)]));
  if (hook && groups.some(g => told[g] === now[g])) {
    // Claude knows and changed nothing: don't go round in circles
    console.log(JSON.stringify({ systemMessage: 'The checks still fail: node ops/check.mjs' }));
    return 0;
  }
  const { failed, tried } = await check(groups, base);
  const bad = new Set(Object.keys(failed).map(x => x.split(':')[0]));
  for (const g of groups) {
    if (!bad.has(g)) passed[g] = now[g];
    else if (hook) told[g] = now[g];
  }
  mkdirSync(join(REPO, '.check'), { recursive: true });
  writeFileSync(STATE, JSON.stringify({ passed, told }));
  if (bad.size) {
    console.error(Object.entries(failed).map(([name, said]) => `=== FAILED ${name}\n${said}`).join('\n\n'));
    return hook ? 2 : 1;
  }
  if (!hook) console.log(`Passed: ${groups.join(', ')}${tried ? ` (${tried} deliberate breaks, all noticed)` : ''}`);
  return 0;
}

process.exitCode = await main();
