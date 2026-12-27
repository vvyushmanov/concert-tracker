/**
 * Integration test for lib/jobSchedule.ts: which jobs a look at the database starts, and in what
 * order. The jobs are the real ones, with next to nothing to do; what they do is in tests of their
 * own. MusicBrainz is tests/fake-provider.ts. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/job-schedule.test.ts
 */
import './require-test-db';
import type { IngestBatchStatus, JobOutcome } from '@prisma/client';
import { betweenBatches } from '@/app/api/ingest/worker';
import { ALONE_AFTER_S, JOBS, runsHere, type Job } from '@/lib/jobRuns';
import { startDueJobs } from '@/lib/jobSchedule';
import { prisma } from '@/lib/prisma';
import { CURRENCIES } from '@/lib/currencies';
import { FakeProvider } from './fake-provider';

const P = '__test_schedule_';
const MIN = 60;
const HOUR = 3600;
let passed = 0;
let bad = 0;
const real = { log: console.log, error: console.error };
/** What the jobs have said since the last check: shown when one fails. */
const said: string[] = [];
const keep = (...a: unknown[]) => void said.push(a.join(' '));
Object.assign(console, { log: keep, warn: keep, error: keep });
const title = (t: string) => real.log(`— ${t} —`);
const check = (ok: boolean, m: string) => {
  ok ? passed++ : bad++;
  real.log(`  ${ok ? '✅' : '❌'} ${m}`);
  if (!ok) for (const line of said) real.log(`       | ${line}`);
  said.length = 0;
};
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  check(g === w, g === w ? m : `${m}\n       got  ${g}\n       want ${w}`);
};
/** Time stands still, for the app too: what is due hangs on seconds, and a busy machine takes some, or sets its clock. */
const now = Math.floor(Date.now() / 1000);
Date.now = () => now * 1000;

const http = new FakeProvider();
/** MusicBrainz knows nobody, and takes until `letGo` to say so. The list of the entry rules has no passports. The bank has a rate for everything. */
let answered = Promise.resolve();
http.answer = async (url) => {
  if (url.pathname.endsWith('/index.json')) return { json: { generated_at: new Date(now * 1000).toISOString(), passports: {} } };
  if (url.hostname === 'api.frankfurter.dev') return { json: CURRENCIES.map((quote) => ({ date: '2026-12-26', base: 'EUR', quote, rate: 2 })) };
  await answered;
  return { json: { artists: [] } };
};

/** A page of a crawl, stored that long ago. */
let pages = 0;
const page = (ago: number, status: IngestBatchStatus = 'DONE') =>
  prisma.ingestBatch.create({ data: { batchId: `${P}${pages++}`, status, payload: '', createdAt: now - ago - 1, finishedAt: status === 'DONE' ? now - ago : null } });
/** A run that ended that long ago. */
const ran = (job: Job, outcome: JobOutcome, ago: number, scope: string | null = null, startedBy = 'schedule') =>
  prisma.jobRun.create({ data: { job, outcome, scope, startedBy, startedAt: now - ago - 1, finishedAt: outcome === 'RUNNING' ? null : now - ago } });

async function clear() {
  await prisma.jobRun.deleteMany();
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P } } });
}
/** No page and no run yet, but for the jobs that have nothing to do with pages. */
async function noCrawl() {
  await clear();
  await ran('look-again', 'DONE', HOUR);
  await ran('entry-rules', 'DONE', HOUR);
  await ran('drive-backup', 'DONE', HOUR);
  await ran('exchange-rates', 'DONE', HOUR);
}
/** Every job did its work that long ago, but for these. */
async function allRan(ago: number, ...but: Job[]) {
  await clear();
  for (const job of JOBS) if (!but.includes(job)) await ran(job, 'DONE', ago);
}
/**
 * What was started and hasn't its end in its row yet. Only this process knows: nobody waits for a long
 * job, so when startDueJobs() is through, its row may not even be there (#235).
 */
const atWork = () => JOBS.flatMap(runsHere);
async function until(ok: () => boolean, what: string) {
  for (const end = performance.now() + 30_000; !ok(); await new Promise((r) => setTimeout(r, 10))) {
    if (performance.now() > end) throw new Error(`waited in vain until ${what}`);
  }
}
/** Look for due jobs → those that were started, in that order, once they have ended. */
async function look(uptime = ALONE_AFTER_S): Promise<string[]> {
  const { _max: { id: before } } = await prisma.jobRun.aggregate({ _max: { id: true } });
  await startDueJobs(uptime);
  await until(() => atWork().length === 0, 'every job has ended');
  const rows = await prisma.jobRun.findMany({ where: { id: { gt: before ?? 0 } }, orderBy: { id: 'asc' } });
  const wrong = rows.filter((r) => r.outcome !== 'DONE' || r.startedBy !== 'schedule' || r.scope !== null);
  if (wrong.length > 0) check(false, `not a good run of the schedule: ${JSON.stringify(wrong)}`);
  return rows.map((r) => r.job);
}
const SETTLED = ['coords', 'delisted', 'metadata'];
/** Whatever pages come. */
const DAILY = ['calendar', 'coords', 'delisted', 'drive-backup', 'entry-rules', 'exchange-rates', 'look-again', 'metadata', 'news'];
const sorted = (jobs: string[]) => [...jobs].sort();

async function main() {
  await clear();
  eq([await prisma.ingestBatch.count(), await prisma.artist.count()], [0, 0], 'the test database has no pages and artists of others');

  title('a crawl');
  eq(sorted(await look()), DAILY, 'nothing has ever come: only what runs every day');
  await noCrawl();
  await page(20 * MIN);
  eq(await look(ALONE_AFTER_S - 1), [], 'a new process waits until the one before is gone');
  await noCrawl();
  await page(50);
  eq(await look(), [], 'a page has just been stored: not yet');
  await noCrawl();
  await page(62);
  eq(sorted(await look()), SETTLED, 'a minute later');
  eq(await look(), [], 'once');
  await noCrawl();
  await page(14 * MIN);
  eq(sorted(await look()), SETTLED, 'the crawl may still go on');
  await noCrawl();
  await page(15 * MIN + 2);
  const all = await look();
  eq(sorted(all), sorted([...SETTLED, 'duplicates', 'calendar', 'news', 'data-sanity']), 'after 15 minutes it is over');
  eq(all.filter((job) => !SETTLED.includes(job)), ['duplicates', 'calendar', 'news', 'data-sanity'], 'duplicates are merged first, then the calendars follow, then the users are told, then the data is checked');
  eq(await look(), [], 'all that once, too');
  await noCrawl();
  await page(20 * MIN);
  await page(0, 'PENDING');
  eq(await look(), [], 'not while a page waits');

  title('after a good run');
  await allRan(9 * MIN);
  await page(2 * MIN);
  eq(await look(), [], 'ten minutes between two, also when pages came');
  await allRan(11 * MIN);
  await page(2 * MIN);
  eq(sorted(await look()), SETTLED, 'then again');
  await allRan(11 * MIN);
  await page(12 * MIN);
  eq(await look(), [], 'not when it has seen them all');
  await allRan(23 * HOUR);
  eq(await look(), [], 'no page since: nothing');
  await allRan(24 * HOUR);
  eq(sorted(await look()), DAILY, 'but some run every day');
  await allRan(24 * HOUR);
  await page(0, 'PENDING');
  eq(sorted(await look()), ['drive-backup', 'entry-rules', 'exchange-rates', 'look-again'], 'the backups, the entry rules, the exchange rates and what a search has found have nothing to do with crawled pages: none keeps them waiting');
  await allRan(24 * HOUR);
  await ran('coords', 'DONE', HOUR, 'x');
  await ran('metadata', 'DONE', HOUR, 'artist-1');
  eq(sorted(await look()), DAILY, 'a run for one artist is none of those');

  title('the concert search (#344)');
  const settings = (values: Record<string, string>) => Promise.all(Object.entries(values).map(([key, value]) =>
    prisma.setting.upsert({ where: { key }, update: { value }, create: { key, value, valueType: 'string', createdAt: 0, updatedAt: 0 } })));
  await settings({ CONCERT_SEARCH: 'keep', CONCERT_SEARCH_KEY: 'made-up' });
  /** It reads its settings before it has a row: a moment longer than the others. */
  const searches = async () => {
    const { _max: { id } } = await prisma.jobRun.aggregate({ _max: { id: true } });
    await look();
    await new Promise((r) => setTimeout(r, 300));
    await until(() => atWork().length === 0, 'the search has ended');
    return (await prisma.jobRun.findMany({ where: { id: { gt: id! }, job: 'search' } })).map((r) => r.outcome);
  };
  await allRan(23 * HOUR);
  await page(20 * MIN);
  eq(await searches(), [], 'pages don’t start it: it costs money');
  await allRan(12 * HOUR, 'search');
  await ran('search', 'DONE', 24 * HOUR);
  await page(0, 'PENDING');
  eq(await searches(), [], 'but they keep it waiting');
  await allRan(12 * HOUR, 'search');
  await ran('search', 'PARTIAL', 23 * HOUR);
  eq(await searches(), [], 'out of money or luck: not again on the same day');
  await allRan(12 * HOUR, 'search');
  await ran('search', 'PARTIAL', 24 * HOUR);
  eq(await searches(), ['DONE'], 'once a day');
  await settings({ CONCERT_SEARCH: 'off' });
  await prisma.setting.delete({ where: { key: 'CONCERT_SEARCH_KEY' } });

  title('after a bad one');
  const again = async (minutes: number, outcomes: JobOutcome[], what: string, job: Job = 'metadata') => {
    const got: string[][] = [];
    for (const ago of minutes === 0 ? [0] : [minutes * MIN - 5, minutes * MIN]) {
      await allRan(12 * HOUR, job);
      await ran(job, 'DONE', 11 * HOUR);
      for (const [i, outcome] of outcomes.entries()) await ran(job, outcome, ago + (outcomes.length - 1 - i) * 10 * MIN);
      got.push(await look());
    }
    eq(got, minutes === 0 ? [[job]] : [[], [job]], what);
  };
  await again(30, ['PARTIAL'], 'after half an hour');
  await again(30, ['FAILED'], 'whatever went wrong');
  await again(60, ['FAILED', 'PARTIAL'], 'after the second in a row an hour');
  await again(240, ['PARTIAL', 'PARTIAL', 'FAILED', 'PARTIAL'], 'and so on');
  await again(360, Array(9).fill('PARTIAL'), 'six hours at most');
  await again(30, ['PARTIAL', 'PARTIAL', 'DONE', 'PARTIAL'], 'a good one in between: from the beginning');
  await again(0, ['INTERRUPTED'], 'one that was interrupted goes on at once');
  await again(60, ['INTERRUPTED', 'INTERRUPTED'], 'but not twice in a row');
  await allRan(12 * HOUR, 'metadata');
  await ran('metadata', 'PARTIAL', 20 * MIN);
  await page(5 * MIN);
  eq(sorted(await look()), ['coords', 'delisted'], 'new pages do not make the wait shorter');
  await allRan(12 * HOUR, 'news');
  await ran('news', 'FAILED', HOUR);
  await page(10 * MIN);
  check(!(await look()).includes('news'), 'and one that belongs to the end of a crawl waits for that, too');
  await allRan(12 * HOUR);
  await ran('duplicates', 'PARTIAL', HOUR);
  eq(await look(), [], 'duplicates that wait for an admin are no reason to try again');
  await page(20 * MIN);
  check((await look()).includes('duplicates'), 'a new crawl is');
  await allRan(12 * HOUR);
  await ran('calendar', 'PARTIAL', HOUR);
  eq(await look(), [], 'nor is one calendar that Google refuses: it has a time of its own');
  await page(16 * MIN);
  check((await look()).includes('calendar'), 'and the others follow the next crawl at once');
  await allRan(2 * HOUR);
  await page(16 * MIN);
  await ran('duplicates', 'PARTIAL', 11 * MIN, null, 'user');
  check((await look()).includes('duplicates'), 'also when an admin has merged since then what they had seen before it');

  title('an artist somebody has just followed');
  for (const [outcome, scope, want, what] of [
    ['PARTIAL', 'artist-5', ['metadata'], 'nobody could say anything: the next run of all artists comes soon'],
    ['INTERRUPTED', 'u5', ['metadata'], 'so it does when the artists of a user were cut off'],
    ['DONE', 'artist-5', [], 'not when all went well'],
  ] as const) {
    await allRan(2 * HOUR);
    await ran('metadata', outcome, HOUR, scope);
    eq(await look(), want, what);
  }
  await ran('metadata', 'PARTIAL', HOUR, 'artist-5');
  await ran('metadata', 'DONE', 11 * MIN);
  eq(await look(), [], 'nor when that run has been there');

  title('one that is at work');
  await allRan(2 * HOUR);
  await ran('metadata', 'RUNNING', 4 * MIN);
  await page(2 * MIN);
  eq(sorted(await look()), ['coords', 'delisted'], 'in another process, or left behind by it');
  await allRan(2 * HOUR);
  await page(20 * MIN);
  await prisma.artist.create({ data: { name: `${P}artist`, createdAt: 1, updatedAt: 1 } });
  let letGo = () => {};
  answered = new Promise((resolve) => { letGo = resolve; });
  // The database takes the row of the long one only when it is told to
  let takeRow = () => {};
  const taken = new Promise<void>((resolve) => { takeRow = resolve; });
  const { create } = prisma.jobRun;
  prisma.jobRun.create = ((args: any) => (args.data.job === 'metadata' ? taken.then(() => create(args)) : create(args))) as any;
  await startDueJobs(ALONE_AFTER_S);
  await until(() => atWork().every(({ job }) => job === 'metadata'), 'only the long one is at work');
  const rows = async () => (await prisma.jobRun.findMany({ where: { startedAt: { gt: now - HOUR }, job: { in: ['metadata', 'data-sanity'] } }, orderBy: { id: 'asc' } })).map((r) => `${r.job} ${r.outcome}`);
  eq(await rows(), ['data-sanity DONE'], 'here: the others do not wait for the long ones');
  await startDueJobs(ALONE_AFTER_S);
  eq([atWork().length, await rows()], [1, ['data-sanity DONE']], 'it is not started again, though it has no row yet');
  takeRow();
  await until(() => atWork().every(({ id }) => id !== null), 'it has a row');
  prisma.jobRun.create = create;
  eq(await rows(), ['data-sanity DONE', 'metadata RUNNING'], 'then it has one');
  await startDueJobs(ALONE_AFTER_S);
  eq([atWork().length, await rows()], [1, ['data-sanity DONE', 'metadata RUNNING']], 'and it is not started again');
  letGo();
  await until(() => atWork().length === 0, 'it has ended');
  eq(await rows(), ['data-sanity DONE', 'metadata DONE'], 'then it has done its work, once');
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });

  title('a merge that went wrong');
  const END: Job[] = ['duplicates', 'calendar', 'news', 'data-sanity'];
  const after = async (...runs: [JobOutcome, number][]) => {
    await allRan(12 * HOUR);
    await page(50 * MIN);
    for (const job of ['delisted', 'coords', 'metadata'] as const) await ran(job, 'DONE', 45 * MIN);
    for (const [outcome, ago] of runs) await ran('duplicates', outcome, ago);
    return look();
  };
  eq(await after(['FAILED', 29 * MIN]), [], 'the calendars, the message and the check wait for its second try');
  eq(await after(['FAILED', 30 * MIN]), END, 'and follow it');
  eq(await after(['FAILED', 31 * MIN], ['FAILED', 0]), END.slice(1), 'not for a third: a merge that never works keeps nobody from the news');
  eq(await after(['RUNNING', 4 * MIN]), [], 'nor does anything overtake one that another process is at');
  eq(await after(['PARTIAL', 11 * MIN]), END.slice(1), 'what waits for an admin holds up nobody');
  await allRan(12 * HOUR, ...END);
  await page(20 * MIN);
  for (const job of ['delisted', 'coords', 'metadata'] as const) await ran(job, 'DONE', 11 * MIN);
  const { findMany } = prisma.cityMapping;
  prisma.cityMapping.findMany = (async () => { throw new Error('the database was away for a moment'); }) as any;
  await startDueJobs(ALONE_AFTER_S);
  prisma.cityMapping.findMany = findMany;
  await until(() => atWork().length === 0, 'the merge has ended');
  eq((await prisma.jobRun.findMany({ where: { job: { in: END } } })).map((r) => `${r.job} ${r.outcome}`), ['duplicates FAILED'], 'one that fails is the last of this look');
  eq(await look(), [], 'and of the next');

  title('when something is in the way');
  await noCrawl();
  await page(20 * MIN);
  let stored = () => {};
  const storing = betweenBatches(() => new Promise<void>((resolve) => { stored = resolve; }));
  eq(sorted(await look()), SETTLED, 'a page has just come: nothing is merged, and nobody is told before that');
  stored();
  await storing;
  eq(await look(), ['duplicates', 'calendar', 'news', 'data-sanity'], 'a minute later');
  await noCrawl();
  await page(20 * MIN);
  await prisma.$executeRawUnsafe('RENAME TABLE IngestBatch TO IngestBatch_away');
  const none = await look().finally(() => prisma.$executeRawUnsafe('RENAME TABLE IngestBatch_away TO IngestBatch'));
  eq([none, said.some((line) => line.startsWith('[job=schedule] could not look'))], [[], true], 'the database is away: it says so');
  eq((await look()).length, 7, 'and the next look finds everything');
}

const alive = setInterval(() => {}, 1000);
main()
  .catch((e) => { bad++; real.error(e); })
  .finally(async () => {
    await clear();
    await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
    await prisma.$disconnect();
    clearInterval(alive);
    real.log(`\n${passed} passed, ${bad} failed`);
    process.exit(bad ? 1 : 0);
  });
