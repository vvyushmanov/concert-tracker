/**
 * Forwarding a Python job's output to the server log (lib/jobLog.ts), and what the ingest
 * worker does after each way a pass can end. No database, no Python: how a run's row is written
 * is in job-runs.test.ts.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { stripAnsi, redact, lineLevel, createLineForwarder, endedWell, logJobExit, jobTag } from '../lib/jobLog';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}

function capture() {
  const lines: [string, string][] = [];
  return {
    lines,
    sink: {
      error: (l: string) => lines.push(['error', l]),
      warn: (l: string) => lines.push(['warn', l]),
      log: (l: string) => lines.push(['log', l]),
    },
  };
}

check(stripAnsi('\x1b[91mERROR\x1b[0m [x]: y') === 'ERROR [x]: y', 'ANSI removed');
check(redact('via http://u:p@1.2.3.4:80 ok') === 'via http://***@1.2.3.4:80 ok', 'proxy credentials masked');
check(redact('?api_key=abc&x=1') === '?api_key=***&x=1', 'api_key masked');
check(redact('see https://example.org/a?b=c') === 'see https://example.org/a?b=c', 'plain URL untouched');

check(lineLevel('ERROR [writer]: x', 'info') === 'error', 'ERROR');
check(lineLevel('CRITICAL [x]: y', 'info') === 'error', 'CRITICAL');
check(lineLevel('WARNING [x]: y', 'info') === 'warn', 'WARNING');
check(lineLevel('INFO [x]: y', 'error') === 'info', 'a new INFO line resets');
check(lineLevel('Traceback (most recent call last):', 'info') === 'error', 'traceback header');
check(lineLevel('  File "x.py", line 1', 'error') === 'error', 'continuation keeps the level');

{
  const c = capture();
  const f = createLineForwarder('[job=ingest id=7]', { sink: c.sink, skip: (l) => l.startsWith('INGEST_RESULT ') });
  f.push('\x1b[94mINFO\x1b[0m [ingest_json]: start\nWARN');
  f.push('ING [writer]: Rejected record 2: no performers\nINGEST_RESULT {"a":1}\n');
  f.push('Traceback (most recent call last):\n  File "w.py", line 3\nValueError: bad http://u:pw@h:1\n\n');
  f.push('INFO [x]: tail without newline');
  f.end();
  const want: [string, string][] = [
    ['log', '[job=ingest id=7] INFO [ingest_json]: start'],
    ['warn', '[job=ingest id=7] WARNING [writer]: Rejected record 2: no performers'],
    ['error', '[job=ingest id=7] Traceback (most recent call last):'],
    ['error', '[job=ingest id=7]   File "w.py", line 3'],
    ['error', '[job=ingest id=7] ValueError: bad http://***@h:1'],
    ['log', '[job=ingest id=7] INFO [x]: tail without newline'],
  ];
  check(JSON.stringify(c.lines) === JSON.stringify(want), `lines split across chunks, levelled, tagged, result skipped (${JSON.stringify(c.lines)})`);
}

{
  const c = capture();
  logJobExit('[t]', 0, c.sink); logJobExit('[t]', 3, c.sink); logJobExit('[t]', 2, c.sink); logJobExit('[t]', 1, c.sink); logJobExit('[t]', null, c.sink);
  check(c.lines.map((l) => l[0]).join(',') === 'log,log,warn,error,error', 'exit 0 / busy / partial / failed / killed');
}
{
  const c = capture();
  logJobExit('[t]', 10, c.sink, { 10: 'more remain' });
  check(c.lines[0][0] === 'log' && c.lines[0][1] === '[t] finished: more remain', 'a script-specific OK code is not a failure');
}
check(endedWell(0) && endedWell(10, { 10: 'more remain' }), 'exit 0 and a script-specific OK code: the work is done');
check([1, 2, 3, 10, null].every((code) => !endedWell(code)), 'failed, partial, busy, unknown, killed: worth another try');
check(/^\[job=metadata id=[0-9a-f]{6}\]$/.test(jobTag('metadata')), 'a job without an id gets one');

const HALF_HOUR = 30 * 60 * 1000;

/** The worker's two passes, with shell scripts in place of the Python ones. */
async function passes() {
  const dir = mkdtempSync(join(tmpdir(), 'job-log-test-'));
  const queue = join(dir, 'codes');
  // Each run takes the next line as its exit code; "kill" is a run that was killed
  const script = `read -r code < codes; sed -i 1d codes; [ "$code" != kill ] || kill -9 $$; exit "$code"\n`;
  for (const name of ['fetch_metadata.py', 'backfill_city_coords.py']) writeFileSync(join(dir, name), script);
  process.env.PYTHON_BIN = '/bin/sh'; // both are read when lib/runScript.ts is imported
  process.env.SCRIPTS_DIR = dir;
  // lib/prisma.ts takes the one that is there
  Object.assign(globalThis, { prisma: { jobRun: {
    create: async () => ({ id: 1 }), updateMany: async () => ({ count: 1 }), findFirst: async () => null, deleteMany: async () => ({ count: 0 }),
  } } });
  const { spawnMetadataRefresh, spawnCoordBackfill } = await import('../app/api/ingest/worker');

  const real = { setTimeout: globalThis.setTimeout, log: console.log, warn: console.warn, error: console.error };
  const retries: { run: () => void; ms: number }[] = [];
  let ended = 0;
  const count = (line: unknown) => { if (/^\[job=\S+ id=\w+\] (finished|failed|skipped)/.test(String(line))) ended++; };

  /** Start a pass whose runs end with these codes → the retries it asked for. */
  const ends = async (start: () => void, ...codes: (number | 'kill')[]) => {
    writeFileSync(queue, codes.map((c) => `${c}\n`).join(''));
    ended = 0;
    retries.length = 0;
    Object.assign(console, { log: count, warn: count, error: count });
    globalThis.setTimeout = ((run: () => void, ms: number) =>
      (ms === HALF_HOUR ? (retries.push({ run, ms }), { unref() {} }) : real.setTimeout(run, ms))) as typeof setTimeout;
    try {
      start();
      for (let i = 0; i < 1000 && ended < codes.length; i++) await new Promise((r) => real.setTimeout(r, 10));
    } finally {
      globalThis.setTimeout = real.setTimeout;
      Object.assign(console, { log: real.log, warn: real.warn, error: real.error });
    }
    if (ended !== codes.length || readFileSync(queue, 'utf8') !== '') check(false, `${codes.length} run(s) expected, ${ended} ended`);
    return [...retries];
  };

  try {
    for (const [name, start] of [['metadata', spawnMetadataRefresh], ['coordinates', spawnCoordBackfill]] as const) {
      for (const [how, code] of [['a write failed', 1], ['a provider failed', 2], ['another run held the lock', 3], ['it was killed', 'kill']] as const) {
        const [retry, ...more] = await ends(start, code);
        check(!!retry && more.length === 0, `${name}, ${how}: one more run in half an hour`);
        check((await ends(retry?.run ?? start, 0)).length === 0, '  that one does its work: no other');
      }
      let next: () => void = start;
      let tries = 0;
      for (; tries < 10; tries++) {
        const [retry] = await ends(next, 1);
        if (!retry) break;
        next = retry.run;
      }
      check(tries === 4, `${name} that fails every time: 4 more runs, then it waits for the next ingest (got ${tries})`);
    }
    check((await ends(spawnCoordBackfill, 10, 10, 0)).length === 0, 'coordinates with more left: the next run starts at once, none in half an hour');
  } finally {
    rmSync(dir, { recursive: true });
  }
}

passes().then(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}, (e) => { console.error(e); process.exit(1); });
