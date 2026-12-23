/**
 * Runs the tests: every *.test.ts in this folder, so a new one needs no entry in a list.
 *
 *   npm run test:unit                 those that need nothing, some at a time
 *   npm run test:db                   those that import ./require-test-db, one after another: they share
 *                                     the database of DATABASE_URL
 *   npm run test:db -- ingest news    only the files with one of these words in their name
 *   npm run test:db -- -v             the output of those that pass, too
 *
 * All of them run, also after one has failed. Exit code: 1 if one failed, 3 if there was none to run. With several databases in TEST_DATABASES (URLs with
 * spaces between them) as many run at the same time: tools/ts-tests.sh.
 */
import { spawn } from 'child_process';
import { readdirSync, readFileSync } from 'fs';
import { availableParallelism } from 'os';
import { join } from 'path';

/** The slowest takes half a minute. One that hangs fails, with its name. */
const DEADLINE_S = 5 * 60;

const [kind, ...rest] = process.argv.slice(2);
const verbose = rest.includes('-v');
const words = rest.filter((arg) => arg !== '-v');
if ((kind !== 'unit' && kind !== 'db') || words.some((word) => word.startsWith('-'))) {
  console.error('usage: tsx tests/run.ts unit|db [-v] [word…]');
  process.exit(2);
}

const needsDatabase = (file: string) => /^import '\.\/require-test-db';/m.test(readFileSync(join(__dirname, file), 'utf8'));
const files = readdirSync(__dirname, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.test\.tsx?$/.test(file) && needsDatabase(file) === (kind === 'db'))
  .filter((file) => words.length === 0 || words.some((word) => file.includes(word)))
  .sort();
if (files.length === 0) {
  console.error(`no ${kind} test file found`);
  process.exit(3);
}

function run(file: string, env: NodeJS.ProcessEnv): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    let output = '';
    // A process group of its own: a test may have started servers and scripts
    const child = spawn(join(__dirname, '../node_modules/.bin/tsx'), [join('tests', file)], { cwd: join(__dirname, '..'), env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const kill = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* it is gone */ } };
    const timer = setTimeout(() => { output += `\nstopped after ${DEADLINE_S} s\n`; kill(); }, DEADLINE_S * 1000);
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    child.on('error', (e) => { output += String(e); resolve({ ok: false, output }); });
    // Not 'close': something it left behind may hold the pipes open
    child.on('exit', (code) => { clearTimeout(timer); setTimeout(() => { kill(); resolve({ ok: code === 0, output }); }, 50); });
  });
}

async function main() {
  const databases = kind === 'db' ? (process.env.TEST_DATABASES?.split(' ').filter(Boolean) ?? []) : [];
  const environments = kind === 'unit' ? Array.from({ length: Math.min(4, availableParallelism()) }, () => process.env)
    : databases.length > 0 ? databases.map((url) => ({ ...process.env, DATABASE_URL: url })) : [process.env];
  const todo = [...files];
  const failed: string[] = [];
  await Promise.all(environments.map(async (env) => {
    for (let file = todo.shift(); file !== undefined; file = todo.shift()) {
      const start = Date.now();
      const { ok, output } = await run(file, env);
      if (!ok) failed.push(file);
      console.log(`${ok ? '✅' : '❌'} ${file} (${((Date.now() - start) / 1000).toFixed(1)} s)${ok && !verbose ? '' : `\n${output}`}`);
    }
  }));
  console.log(`\n${files.length - failed.length} of ${files.length} ${kind} test files passed${failed.length > 0 ? `. Failed: ${failed.sort().join(', ')}` : ''}`);
  process.exit(failed.length > 0 ? 1 : 0);
}

void main();
