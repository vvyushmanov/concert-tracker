/**
 * Integration test for the row of every background run (#65, lib/jobRuns.ts) and for what the
 * admin page and the metrics make of them (lib/jobHealth.ts). Shell scripts play the Python ones.
 * Needs a test database (tools/test-db.sh):
 *   npx tsx tests/job-runs.test.ts
 */
import './require-test-db';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { JobOutcome } from '@prisma/client';
import { prisma } from '@/lib/prisma';

const dir = mkdtempSync(join(tmpdir(), 'job-runs-test-'));
process.env.PYTHON_BIN = '/bin/sh'; // both are read when lib/runScript.ts is imported
process.env.SCRIPTS_DIR = dir;
process.env.METRICS_TOKEN = 'test-token';
const play = (script: string, body: string) => writeFileSync(join(dir, script), body);

const P = '__test_jobruns_';
const DAY = 24 * 3600;
const now = Math.floor(Date.now() / 1000);
let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  check(g === w, g === w ? m : `${m}\n       got  ${g}\n       want ${w}`);
};

/** Until it holds, at most 5 s: the end of a run is written after its caller went on. */
async function until(what: () => Promise<boolean> | boolean): Promise<boolean> {
  for (let i = 0; i < 500; i++) {
    if (await what()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}
const newest = () => prisma.jobRun.findFirst({ orderBy: { id: 'desc' } });
const ended = async () => {
  await until(async () => (await newest())?.outcome !== 'RUNNING');
  return newest();
};
const add = (job: string, startedAt: number, outcome: JobOutcome, more: { scope?: string; exitCode?: number; took?: number; error?: string; summary?: string } = {}) => {
  const { took = 60, ...rest } = more;
  return prisma.jobRun.create({ data: { job, startedAt, outcome, startedBy: 'schedule', finishedAt: outcome === 'RUNNING' ? null : startedAt + took, ...rest } });
};
const clear = () => prisma.jobRun.deleteMany({});
/** Without the table, as when the database is away. */
const rename = (from: string, to: string) => prisma.$executeRawUnsafe(`RENAME TABLE \`${from}\` TO \`${to}\``);

async function cleanup() {
  for (const t of ['JobRun', 'IngestBatch']) await rename(`${t}_away`, t).catch(() => {});
  await clear();
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
}

async function main() {
  const { recordRun, resultOf, runJob, runsHere, runTask, sweep, TASK_GRACE } = await import('@/lib/jobRuns');
  const { jobHealth } = await import('@/lib/jobHealth');
  const { checkDelisted } = await import('@/lib/delisted');
  const { runDataCheck } = await import('@/lib/dataSanity');
  await cleanup(); // of a run that was cut off
  const real = { log: console.log, warn: console.warn, error: console.error };
  let log: string[] = [];
  /** The jobs' own lines are part of what is checked, not of this test's output. */
  const quiet = async <T>(work: () => Promise<T>): Promise<T> => {
    log = [];
    const keep = (...a: unknown[]) => void log.push(a.join(' '));
    Object.assign(console, { log: keep, warn: keep, error: keep });
    try {
      return await work();
    } finally {
      Object.assign(console, real);
    }
  };

  console.log('— what an exit code means —');
  const said = 'JOB_RESULT {"summary": "3 found", "error": "one source is down"}';
  const run = (code: number | null, answer = '', more = {}) =>
    ({ code, answer, timedOut: false, ended: code === null ? 'killed by SIGKILL' : `exit ${code}`, stderrTail: 'INFO [x]: a\nERROR [x]: b\n', ...more });
  const outcomeOf = (...a: Parameters<typeof resultOf>) => resultOf(...a).outcome;
  eq([outcomeOf(run(0)), outcomeOf(run(0, said))], ['DONE', 'DONE'], '0: done');
  eq([outcomeOf(run(1)), outcomeOf(run(1, said))], ['FAILED', 'FAILED'], '1: failed');
  eq(outcomeOf(run(2, said)), 'PARTIAL', '2, some lookups failed: partly');
  eq([outcomeOf(run(2)), outcomeOf(run(3, said))], ['FAILED', 'FAILED'], 'but failed without a word from the script: Python exits with 2 when it can\'t open it. So has any other');
  eq([outcomeOf(run(null)), outcomeOf(run(2, said, { timedOut: true }))], ['FAILED', 'FAILED'], 'killed or stopped: failed');
  eq(resultOf(run(2, said)), { outcome: 'PARTIAL', exitCode: 2, summary: '3 found', error: 'one source is down' }, 'the script\'s own words are kept');
  eq(resultOf(run(1)).error, 'exit 1; last line: ERROR [x]: b', 'without any: how it ended and its last line');
  eq(resultOf(run(1, 'JOB_RESULT {"summ')).error, 'exit 1; last line: ERROR [x]: b', 'also when the word was cut off');

  console.log('— a run and its row —');
  const untilGo = `touch running; while [ ! -e go ]; do sleep 0.02; done; echo '${said}'; exit 2\n`;
  play('refresh_playcounts.py', untilGo);
  await quiet(async () => {
    const going = runJob('refresh_playcounts.py', [], { job: 'metadata', scope: 'artist-7', startedBy: 'user', tag: '[t]' });
    await until(() => existsSync(join(dir, 'running')));
    const during = await newest();
    play('go', '');
    const { code } = await going;
    const after = await ended();
    return { during, code, after };
  }).then(({ during, code, after }) => {
    eq([during?.job, during?.scope, during?.startedBy, during?.outcome, during?.finishedAt], ['metadata', 'artist-7', 'user', 'RUNNING', null], 'while it runs');
    eq([after?.id, after?.outcome, after?.exitCode, after?.summary, after?.error], [during?.id, 'PARTIAL', 2, '3 found', 'one source is down'], 'and when it ended: the same row');
    check(code === 2 && after!.finishedAt! >= after!.startedAt && !log.some((l) => l.includes('JOB_RESULT')), 'its caller gets the exit code, the log not the result line');
  });

  const playAndRun = (body: string, deadlineS?: number) => quiet(async () => {
    play('ingest_json.py', body);
    await runJob('ingest_json.py', [], { job: 'coords', startedBy: 'schedule', tag: '[t]', deadlineS });
    return ended();
  });
  let row = await playAndRun('echo "OperationalError: http://me:secret@db:1 is away" >&2; exit 1\n');
  eq([row?.outcome, row?.exitCode, row?.error], ['FAILED', 1, 'exit 1; last line: OperationalError: http://***@db:1 is away'], 'one that crashes: its last line, without the password');
  row = await playAndRun('kill -9 $$\n');
  eq([row?.outcome, row?.exitCode, row?.error], ['FAILED', null, 'killed by SIGKILL'], 'one that is killed');
  row = await playAndRun('exec sleep 30\n', 0.3);
  eq([row?.outcome, row?.error], ['FAILED', 'stopped after 0.3 s'], 'one that hangs');
  row = await playAndRun(`echo 'JOB_RESULT {"summary": "${'😀'.repeat(600)}", "error": "${'ü'.repeat(1200)}"}'\n`);
  eq([row?.outcome, [...row!.summary!].length, row?.error?.length], ['DONE', 500, 1000], 'a long text is cut, between two characters');

  await quiet(() => recordRun({ job: 'flights', startedBy: 'schedule' }, async () => { throw new Error('\nInvalid `prisma.x.findMany()` invocation:\n\n\nThe table `X`\ndoes not exist'); }));
  row = await ended();
  eq([row?.job, row?.outcome, row?.error], ['flights', 'FAILED', 'The table `X` does not exist'], 'a job that throws has failed, and its caller goes on');

  console.log('— a job of this process —');
  await clear();
  const coords = { job: 'coords', startedBy: 'schedule', tag: '[t]' } as const;
  const task = (work: Parameters<typeof runTask>[1], deadlineS = 30) => runTask({ ...coords, deadlineS }, work);
  let during: unknown;
  let result = await quiet(() => task(async (_, own) => { during = [own.id !== null, runsHere('coords').length]; return { outcome: 'DONE', summary: '3 found' }; }));
  row = await ended();
  eq(during, [true, 1], 'has a row while it runs');
  eq([result, row?.outcome, row?.summary, row?.exitCode, log], [{ outcome: 'DONE', summary: '3 found' }, 'DONE', '3 found', null, ['[t] done - 3 found']], 'and when it ended; the log says it, too');
  await quiet(() => task(async () => { throw new Error('no such table'); }));
  row = await ended();
  eq([row?.outcome, row?.error, log[0].startsWith('[t] failed:'), log.at(-1)], ['FAILED', 'no such table', true, '[t] failed - no such table'], 'one that throws has failed');

  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await quiet(async () => {
    const first = task(async () => { await held; return { outcome: 'DONE' }; });
    const second = await task(async () => ({ outcome: 'DONE' }));
    const other = await runTask({ ...coords, scope: 'u1', deadlineS: 30 }, async () => ({ outcome: 'DONE' }));
    release();
    return [second, other?.outcome, (await first)?.outcome, (await task(async () => ({ outcome: 'DONE' })))?.outcome];
  }).then((got) => eq(got, [null, 'DONE', 'DONE', 'DONE'], 'it runs once at a time, another scope beside it'));

  // Its pause ends when it is told to stop
  const pause = (signal: AbortSignal) => new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  result = await quiet(() => task(async (signal) => { await pause(signal); return { outcome: 'DONE' }; }, 0.1));
  row = await ended();
  eq([result?.outcome, row?.error], ['FAILED', 'stopped after 0.1 s'], 'one that takes too long is told to stop');
  result = await quiet(() => task(async (signal) => { await pause(signal).catch(() => {}); return { outcome: 'PARTIAL', summary: '1 of 3', error: 'stopped at its deadline' }; }, 0.1));
  row = await ended();
  eq([result?.outcome, row?.summary, row?.error], ['PARTIAL', '1 of 3', 'stopped at its deadline'], 'and may say what it did');

  TASK_GRACE.seconds = 0.1;
  let letGo = () => {};
  const deaf = new Promise<void>((resolve) => { letGo = resolve; });
  await quiet(async () => {
    const stuck = await task(async () => { await deaf; return { outcome: 'DONE' }; }, 0.1);
    const meanwhile = await task(async () => ({ outcome: 'DONE' }));
    letGo();
    await until(() => log.some((l) => l.includes('has ended after all')));
    return [stuck, meanwhile, (await task(async () => ({ outcome: 'DONE' })))?.outcome];
  }).then((got) => eq(got, [{ outcome: 'FAILED', error: 'told to stop after 0.1 s, and is still at work' }, null, 'DONE'], "one that doesn't listen: its caller goes on, and the next run waits until it has ended"));
  eq((await prisma.jobRun.findMany({ where: { error: { contains: 'still at work' } } })).map((r) => r.outcome), ['FAILED'], 'its late end changes nothing in its row');

  await quiet(() => task(async (_, own) => {
    own.progress = { step: 'images', n: 4, steps: 4, done: 120, of: 400, found: 7, since: 0 };
    throw new Error('no such table');
  }));
  row = await ended();
  eq([row?.outcome, row?.summary], ['FAILED', 'Stopped at step 4 of 4, looking for images: 120 of 400 artists, 7 found'], 'one that ends without a word about what it did: how far it had come');

  console.log('— the database is away —');
  await clear();
  await rename('JobRun', 'JobRun_away');
  let worked = false;
  await quiet(async () => {
    await recordRun({ job: 'flights', startedBy: 'schedule' }, async () => { worked = true; return { outcome: 'DONE', summary: 'x' }; });
    await until(() => log.some((l) => l.includes('next try in')));
    await rename('JobRun_away', 'JobRun');
    await until(async () => (await prisma.jobRun.count()) > 0);
  });
  row = await newest();
  check(worked, 'the job runs all the same');
  eq([row?.job, row?.outcome, row?.summary, row?.finishedAt !== null], ['flights', 'DONE', 'x', true], 'and its row is written once the table is back');

  console.log('— a process that is gone —');
  await clear();
  rmSync(join(dir, 'go'));
  rmSync(join(dir, 'running'));
  play('refresh_playcounts.py', untilGo);
  const [dead, young] = [await add('coords', now - 6 * 60, 'RUNNING'), await add('flights', now - 4 * 60, 'RUNNING')];
  const outcomes = async (...ids: number[]) => {
    const rows = new Map((await prisma.jobRun.findMany({ where: { id: { in: ids } } })).map((r) => [r.id, r.outcome]));
    return ids.map((id) => rows.get(id));
  };
  await quiet(async () => {
    const going = runJob('refresh_playcounts.py', [], { job: 'metadata', startedBy: 'schedule', tag: '[t]' });
    await until(() => existsSync(join(dir, 'running')));
    const own = (await newest())!.id;
    await prisma.jobRun.update({ where: { id: own }, data: { startedAt: now - 3 * 3600 } }); // a long one
    const fresh = await sweep(now, 4 * 60);
    const before = await outcomes(dead.id, young.id, own);
    const found = await sweep(now, 6 * 60);
    const after = await outcomes(dead.id, young.id, own);
    const { finishedAt } = await prisma.jobRun.findUniqueOrThrow({ where: { id: dead.id } });
    await prisma.jobRun.update({ where: { id: own }, data: { startedAt: now - 5 * 3600 } });
    await sweep(now, 6 * 60);
    const [tooLong] = await outcomes(own);
    play('go', '');
    await going;
    await until(() => log.some((l) => l.includes('counts as interrupted already')));
    return { fresh, before, found, after, finishedAt, tooLong, late: (await outcomes(own))[0], told: log.some((l) => /ended as PARTIAL/.test(l)) };
  }).then((s) => {
    eq([s.fresh, s.before], [0, ['RUNNING', 'RUNNING', 'RUNNING']], 'a new process leaves the old one\'s rows alone: that one may still be at work');
    eq([s.found, s.after, s.finishedAt], [1, ['INTERRUPTED', 'RUNNING', 'RUNNING'], now], 'five minutes later they are interrupted. Not a row the newcomer may have made, nor its own run');
    eq(s.tooLong, 'INTERRUPTED', 'its own too, when it is older than any run can be');
    check(s.late === 'INTERRUPTED' && s.told, 'what a run says after that changes nothing, and is in the log');
  });

  console.log('— old rows —');
  await clear();
  const old = now - 40 * DAY;
  const good = await add('delisted', old + 5, 'DONE');
  const stays = [
    good,
    await add('delisted', now - 29 * DAY, 'FAILED'),
    await add('delisted', old, 'RUNNING'),
    await add('coords', old, 'FAILED'), // another job's: its own next run deletes it
  ].map((r) => r.id);
  await add('delisted', old, 'DONE');
  await add('delisted', old + 6, 'DONE', { scope: 'u1' });
  await add('delisted', old + 7, 'PARTIAL');
  await quiet(() => recordRun({ job: 'delisted', startedBy: 'schedule' }, async () => ({ outcome: 'FAILED' })));
  await until(async () => (await prisma.jobRun.count()) === 5);
  eq((await prisma.jobRun.findMany({ orderBy: { id: 'asc' }, take: 4 })).map((r) => r.id), stays, 'go after 30 days, but not the last good one');
  await quiet(() => recordRun({ job: 'delisted', startedBy: 'schedule' }, async () => ({ outcome: 'DONE' })));
  check(await until(async () => (await prisma.jobRun.count({ where: { id: good.id } })) === 0), 'until there is a newer good one');

  console.log('— the look for vanished concerts —');
  await clear();
  await quiet(checkDelisted);
  row = await ended();
  eq([row?.job, row?.startedBy, row?.outcome, row?.error], ['delisted', 'schedule', 'DONE', null], 'has a row');
  await rename('IngestBatch', 'IngestBatch_away');
  await quiet(checkDelisted).finally(() => rename('IngestBatch_away', 'IngestBatch'));
  row = await ended();
  check(row?.outcome === 'FAILED' && !!row.error?.includes('IngestBatch'), `and an error is in it (${row?.error})`);

  console.log('— the data check —');
  await clear();
  await quiet(runDataCheck);
  row = await ended();
  check(row?.job === 'data-sanity' && row.startedBy === 'schedule' && row.outcome === 'DONE' && !!row.summary && row.error === null, `has a row that says what it found (${row?.summary})`);

  console.log('— how the jobs are doing —');
  await clear();
  await add('metadata', now - 5000, 'DONE', { took: 2160 });
  await add('metadata', now - 2000, 'PARTIAL', { exitCode: 2, error: 'MusicBrainz is down' });
  await add('metadata', now - 900, 'FAILED', { scope: 'artist-1' });
  await add('metadata', now - 500, 'RUNNING', { scope: 'u1' });
  await add('coords', now - 700, 'INTERRUPTED');
  await add('flights', now - 100, 'RUNNING');
  const by = async (job: string, limited = false) => (await jobHealth(now)).find((j) => j.job === job && j.limited === limited)!;
  let m = await by('metadata');
  eq([m.last?.error, m.lastGood?.startedAt, m.running], ['MusicBrainz is down', now - 5000, null], 'the last run over all artists, however it ended, and the last good one');
  m = await by('metadata', true);
  eq([m.last?.scope, m.last?.outcome, m.running?.scope], ['artist-1', 'FAILED', 'u1'], 'the runs for one artist or one user are told apart');
  const c = await by('data-sanity');
  eq([c.last, c.lastGood, c.running, c.waiting], [null, null, null, null], 'a job that never ran');

  const checked = [null, now - 31 * DAY, now - 29 * DAY];
  const stamp = { createdAt: now, updatedAt: now };
  const { id: countryId } = await prisma.country.findFirstOrThrow();
  const { id: cityNormalizedId } = await prisma.cityNormalized.create({ data: { normalizedCity: `${P}city`, countryId, ...stamp } });
  const waiting = async () => [(await by('metadata')).waiting!, (await by('coords')).waiting!];
  const [artists0, cities0] = await waiting();
  await prisma.artist.createMany({
    data: [null, '', '11111111-1111-4111-8111-111111111111'].flatMap((mbid, i) => checked.map((mbidCheckedAt, k) => ({ name: `${P}${i}${k}`, mbid, mbidCheckedAt, ...stamp }))),
  });
  await prisma.cityMapping.createMany({
    data: [null, 52.5].flatMap((latitude, i) => checked.map((coordsCheckedAt, k) => ({
      originalCity: `${P}${i}${k}`, countryId, cityNormalizedId, latitude, longitude: latitude, coordsCheckedAt, source: 'text_normalized' as const, ...stamp,
    }))),
  });
  const [artists, cities] = await waiting();
  eq([artists - artists0, cities - cities0], [4, 2], 'what waits: without an answer, and not asked about in the last 30 days');

  console.log('— the metrics —');
  const { GET } = await import('@/app/api/ingest/metrics/route');
  const metrics = async () => {
    const res = await quiet(() => GET(new Request('http://localhost/api/ingest/metrics', { headers: { authorization: 'Bearer test-token' } })));
    return { status: res.status, text: await res.text() };
  };
  let got = await metrics();
  check(got.status === 200 && got.text.includes('concert_job_last_outcome{job="metadata",outcome="PARTIAL"} 1\n')
    && got.text.includes(`concert_job_waiting{job="coords"} ${cities}\n`), 'have the jobs');
  await rename('JobRun', 'JobRun_away');
  got = await metrics().finally(() => rename('JobRun_away', 'JobRun'));
  check(got.status === 200 && got.text.includes('concert_up 1\n') && !got.text.includes('concert_job_') && log.some((l) => l.includes('job metrics query failed')),
    'without them the others are still there');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    rmSync(dir, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
