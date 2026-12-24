/**
 * tests/run.ts runs all the others, so what it says about them has to be right: it plays a folder
 * with tests that pass, fail and leave something behind. Pure:
 *   npx tsx tests/run.test.ts
 */
import { spawn, spawnSync } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, what: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(`  ${ok ? '✅' : '❌'} ${what}${ok ? '' : `\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`}`);
};

const root = mkdtempSync(join(tmpdir(), 'run-test-'));
mkdirSync(join(root, 'tests/deep'), { recursive: true });
symlinkSync(join(__dirname, '../node_modules'), join(root, 'node_modules'));
for (const own of ['run.ts', 'no-network.ts']) copyFileSync(join(__dirname, own), join(root, 'tests', own));
const file = (name: string, code: string) => writeFileSync(join(root, 'tests', name), code);
file('require-test-db.ts', "console.log('database', process.env.DATABASE_URL);");
file('helper.ts', 'process.exit(1);');
file('good.test.ts', "console.log('all well');");
file('deep/leaves.test.ts', "import { spawn } from 'child_process';\nspawn('sleep', ['60'], { stdio: 'inherit' });\nsetTimeout(() => process.exit(0), 100);");
file('stored.test.ts', "import './require-test-db';");

/** → exit code, the files with ✅ or ❌, and all it said. */
const run = (args: string[], env = {}) => {
  const { status, stdout, stderr } = spawnSync(join(root, 'node_modules/.bin/tsx'), ['tests/run.ts', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, TEST_DATABASES: '', ...env } });
  return { status, files: [...stdout.matchAll(/^(✅|❌) (\S+)/gm)].map((m) => m[1] + m[2]).sort(), said: stdout + stderr };
};

async function main() {
  let r = run(['unit']);
  eq([r.status, r.files], [0, ['✅deep/leaves.test.ts', '✅good.test.ts']], 'finds the tests, also one that leaves a process behind; helpers are none');
  eq(r.said.includes('all well'), false, 'a test that passes says nothing');
  eq(run(['unit', '-v', 'good']).said.includes('all well'), true, 'unless asked to');
  file('asks.test.ts', "fetch('https://provider.invalid/').catch(() => {}).then(() => process.exit(0));");
  r = run(['unit', 'asks']);
  eq([r.status, r.files, r.said.includes('REFUSED')], [1, ['❌asks.test.ts'], true], 'one that asks somebody outside fails, though it caught the error');
  rmSync(join(root, 'tests/asks.test.ts'));
  r = run(['db'], { DATABASE_URL: 'one' });
  eq([r.status, r.files], [0, ['✅stored.test.ts']], 'those of the database apart');
  eq(run(['db', '-v'], { DATABASE_URL: 'one', TEST_DATABASES: 'two ' }).said.includes('database two'), true, 'on a database of its own');

  // Two at a time, and the one that measures the server only when both are done
  const note = (name: string, ms: number) => `import './require-test-db';\nconst say = (what: string) => require('fs').appendFileSync('order', what + ' ');\nsay('${name}');\nsetTimeout(() => say('/${name}'), ${ms});`;
  file('alone.test.ts', `${note('alone', 0)}\n// SHOW GLOBAL STATUS`);
  file('slow.test.ts', note('slow', 1500));
  file('stored.test.ts', note('stored', 0));
  run(['db'], { TEST_DATABASES: 'one two' });
  eq(readFileSync(join(root, 'order'), 'utf8').trim().split(' ').slice(-3), ['/slow', 'alone', '/alone'], 'one that measures the server runs when the others are done');

  // Stopped while a test runs: that test is gone too. If not, it ends by itself, but later than this looks
  file('long.test.ts', "require('fs').writeFileSync('pid', String(process.pid)); setTimeout(() => {}, 30_000);");
  const stopped = spawn(join(root, 'node_modules/.bin/tsx'), ['tests/run.ts', 'unit', 'long'], { cwd: root, stdio: 'ignore' });
  const ended = new Promise<number | null>((resolve) => stopped.on('exit', resolve));
  const until = async (what: () => boolean) => { for (let i = 0; i < 1000 && !what(); i++) await new Promise((r) => setTimeout(r, 10)); return what(); };
  const pidFile = join(root, 'pid');
  await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '');
  const alive = () => { try { process.kill(Number(readFileSync(pidFile, 'utf8')), 0); return true; } catch { return false; } };
  const before = alive();
  stopped.kill('SIGTERM');
  eq([before, await ended, await until(() => !alive())], [true, 130, true], 'stopped, it takes the test at work with it');
  rmSync(join(root, 'tests/long.test.ts'));

  file('bad.test.ts', "console.log('what went wrong'); process.exitCode = 1;");
  file('broken.test.ts', "throw new Error('no such thing');");
  r = run(['unit']);
  eq([r.status, r.files], [1, ['✅deep/leaves.test.ts', '✅good.test.ts', '❌bad.test.ts', '❌broken.test.ts']], 'one that fails fails the run, and the others go on');
  eq([r.said.includes('what went wrong'), r.said.includes('no such thing'), r.said.includes('2 of 4 unit test files passed. Failed: bad.test.ts, broken.test.ts')], [true, true, true], 'it says why');
  eq(run(['unit', 'good']).status, 0, 'only the one it is asked for');
  eq([run(['unit', 'nothing']).status, run(['all']).status, run(['unit', '--fast']).status], [3, 2, 2], 'nothing found, or not understood: no success');
}

main()
  .catch((e) => { console.error(e); failed++; })
  .finally(() => {
    rmSync(root, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
