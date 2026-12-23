/**
 * How the web app runs a Python script (#65, lib/runScript.ts): what comes back, and that every
 * script ends, also one that hangs. And what is built on it: one Last.fm sync at a time per user
 * (lib/artistSync.ts). Shell scripts play the Python ones; no database:
 *   npx tsx tests/run-script.test.ts
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const dir = mkdtempSync(join(tmpdir(), 'run-script-test-'));
process.env.PYTHON_BIN = '/bin/sh'; // both are read when lib/runScript.ts is imported
process.env.SCRIPTS_DIR = dir;
const play = (script: string, body: string) => writeFileSync(join(dir, script), body);
// Longer than the test waits, and still not for ever, should nothing stop it
const HANG = 'i=0; while [ $i -lt 1800 ]; do sleep 0.05; i=$((i+1)); done';

let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};

/** Does what `run` does, with the console's lines caught. */
async function quietly<T>(run: () => Promise<T>): Promise<{ result: T; log: string; ms: number }> {
  const real = { log: console.log, warn: console.warn, error: console.error };
  const lines: string[] = [];
  const keep = (...a: unknown[]) => void lines.push(a.join(' '));
  Object.assign(console, { log: keep, warn: keep, error: keep });
  const start = Date.now();
  try {
    return { result: await run(), ms: Date.now() - start, log: lines.join('\n') };
  } finally {
    Object.assign(console, real);
  }
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (what: () => boolean) => {
  for (let i = 0; i < 500 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
};

async function main() {
  const { runScript, DEADLINE_S, GRACE } = await import('../lib/runScript');
  const { syncArtists } = await import('../lib/artistSync');
  const run = (deadlineS?: number) => quietly(() => runScript('ingest_json.py', ['--input-json=x'], { tag: '[t]', answers: ['ANSWER '], deadlineS }));

  console.log('— a script that ends —');
  play('ingest_json.py', `echo "$1"; echo 'ANSWER {"a":"Üsküdar"}'; echo 'ERROR [x]: bad' >&2; exit 2\n`);
  let r = await run();
  check(r.result.code === 2 && r.result.ended === 'exit 2' && !r.result.timedOut, 'its exit code comes back');
  check(r.result.answer === 'ANSWER {"a":"Üsküdar"}' && !r.log.includes('ANSWER'), 'its answer too, and is not in the log');
  check(r.log.includes('[t] --input-json=x') && r.log.includes('[t] ERROR [x]: bad') && r.result.stderrTail.includes('bad'), 'its other lines are');
  play('ingest_json.py', 'kill -9 $$\n');
  r = await run();
  check(r.result.code === null && r.result.ended === 'killed by SIGKILL' && !r.result.timedOut, 'one that somebody else killed says so');
  rmSync(join(dir, 'ingest_json.py'));
  check(((await run()).result.code ?? 0) !== 0, 'one that is not there has failed');

  console.log('— a script that hangs —');
  GRACE.seconds = 5;
  play('ingest_json.py', `echo "ANSWER $$"; ${HANG}\n`);
  r = await run(0.3);
  check(r.result.timedOut && r.result.code === null && r.result.ended === 'stopped after 0.3 s', `is stopped at its deadline (${r.result.ended})`);
  check(!r.log.includes('killing it'), `SIGTERM is enough for one that listens (${r.ms} ms)`);
  GRACE.seconds = 0.5;
  play('ingest_json.py', `trap "" TERM; echo "ANSWER $$"; ${HANG}\n`);
  r = await run(0.3);
  const pid = Number(r.result.answer.slice('ANSWER '.length));
  check(r.result.timedOut && r.result.code === null && r.log.includes('killing it'), 'one that ignores SIGTERM is killed');
  check(pid > 0 && !alive(pid) && r.ms >= 800 && r.ms < 5000, `and gone, after the deadline and the grace (${r.ms} ms)`);
  play('ingest_json.py', 'sleep 20 & echo "ANSWER $!"\n');
  r = await run();
  check(r.result.code === 0 && r.ms < 5000, `one that leaves a process behind with its output open has ended all the same (${r.ms} ms)`);
  process.kill(Number(r.result.answer.slice('ANSWER '.length)));

  console.log('— every script —');
  check(Object.entries(DEADLINE_S).every(([name, s]) => s > 0 && s <= 3 * 3600 && existsSync(join(__dirname, '../scripts', name))), 'has a deadline, and exists');
  const starts = ['app', 'lib'].flatMap((top) =>
    readdirSync(join(__dirname, '..', top), { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f) && /['"](node:)?child_process['"]/.test(readFileSync(join(__dirname, '..', top, f), 'utf8')))
      .map((f) => `${top}/${f}`));
  check(starts.join() === 'lib/runScript.ts', `is started by lib/runScript.ts, nowhere else (${starts.join(', ')})`);

  console.log('— a Last.fm sync —');
  check(DEADLINE_S['sync_user_artists.py'] >= 5 * 60, 'has time for a library of 10,000 artists, about 2 min');
  // Notes each start, and ends when the test says so
  play('sync_user_artists.py', `echo "$2" >> started; while [ ! -e "go-$2" ]; do sleep 0.02; done; echo 'SYNC_RESULT {"synced": 3, "created": 0, "updated": 3}'\n`);
  const started = () => (existsSync(join(dir, 'started')) ? readFileSync(join(dir, 'started'), 'utf8').split('\n').filter(Boolean) : []);
  await quietly(async () => {
    const first = syncArtists(1);
    await until(() => started().length === 1);
    const second = await syncArtists(1);
    const other = syncArtists(2);
    await until(() => started().length === 2);
    const begun = started();
    play('go-1', '');
    play('go-2', '');
    return { first: await first, second, other: await other, begun, again: await syncArtists(1), all: started() };
  }).then(({ result: s }) => {
    check(s.second.status === 409 && 'error' in s.second.body && /being synced already/.test(s.second.body.error), `a second one of the same user is told so (${JSON.stringify(s.second)})`);
    check(s.begun.join() === '1,2', `and starts nothing; another user's starts (${s.begun.join()})`);
    check(s.first.status === 200 && 'synced' in s.first.body && s.first.body.synced === 3 && s.other.status === 200, 'the first one ends as if nothing had been');
    check(s.again.status === 200 && s.all.join() === '1,2,1', 'then the user can sync again');
  });
  DEADLINE_S['sync_user_artists.py'] = 0.3;
  rmSync(join(dir, 'go-1'));
  const hung = (await quietly(() => syncArtists(1))).result;
  play('go-1', '');
  DEADLINE_S['sync_user_artists.py'] = 60;
  const next = (await quietly(() => syncArtists(1))).result;
  check(hung.status === 504 && next.status === 200, `one that hangs is stopped, and the user can try again (${hung.status}, ${next.status})`);

  console.log('— no process at all —');
  rmSync(dir, { recursive: true }); // the folder it would start in
  r = await run();
  check(r.result.code === null && r.result.ended.startsWith('could not start: '), `the caller hears why (${r.result.ended})`);
}

// What must not happen here is a wait without an end. Not unref(): with nothing left to wait for, Node
// would end with 0. Not console.error: quietly() may hold it
setTimeout(() => {
  process.stderr.write('  ❌ still waiting after a minute\n');
  process.exit(1);
}, 60_000);

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(() => {
    rmSync(dir, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
