/**
 * tests/run.ts runs all the others, so what it says about them has to be right: it plays a folder
 * with tests that pass, fail and leave something behind. Pure:
 *   npx tsx tests/run.test.ts
 */
import { spawnSync } from 'child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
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
copyFileSync(join(__dirname, 'run.ts'), join(root, 'tests/run.ts'));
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

try {
  let r = run(['unit']);
  eq([r.status, r.files], [0, ['✅deep/leaves.test.ts', '✅good.test.ts']], 'finds the tests, also one that leaves a process behind; helpers are none');
  eq(r.said.includes('all well'), false, 'a test that passes says nothing');
  eq(run(['unit', '-v', 'good']).said.includes('all well'), true, 'unless asked to');
  r = run(['db'], { DATABASE_URL: 'one' });
  eq([r.status, r.files], [0, ['✅stored.test.ts']], 'those of the database apart');
  eq(run(['db', '-v'], { DATABASE_URL: 'one', TEST_DATABASES: 'two ' }).said.includes('database two'), true, 'on a database of its own');

  file('bad.test.ts', "console.log('what went wrong'); process.exitCode = 1;");
  file('broken.test.ts', "throw new Error('no such thing');");
  r = run(['unit']);
  eq([r.status, r.files], [1, ['✅deep/leaves.test.ts', '✅good.test.ts', '❌bad.test.ts', '❌broken.test.ts']], 'one that fails fails the run, and the others go on');
  eq([r.said.includes('what went wrong'), r.said.includes('no such thing'), r.said.includes('2 of 4 unit test files passed. Failed: bad.test.ts, broken.test.ts')], [true, true, true], 'it says why');
  eq(run(['unit', 'good']).status, 0, 'only the one it is asked for');
  eq([run(['unit', 'nothing']).status, run(['all']).status, run(['unit', '--fast']).status], [3, 2, 2], 'nothing found, or not understood: no success');
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
