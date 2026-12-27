/**
 * When the background jobs run that nobody starts (#65). Once a minute the app asks the database what
 * is due: when the last page of a crawl was stored (IngestBatch), and how each job's last runs ended
 * (JobRun). Nothing of it is kept in memory, so a restart forgets nothing.
 *
 * A job is due when a page was stored after its last good run began, and none has come for a while.
 * Some also run once a day. A run that left work behind is tried again, after a wait that grows.
 *
 * Not here: what a user starts (lib/metadataJobs.ts, lib/concertSearch/soon.ts), it runs at once; flights and
 * Spotify, they have a time of their own per concert and account (FlightOffer.nextAt, SpotifyAccount.nextAt).
 *
 * Server only.
 */
import type { JobOutcome } from '@prisma/client';
import { betweenBatches, drainLoop } from '@/app/api/ingest/worker';
import { fillCityCoords } from '@/lib/cityCoords';
import { searchDaily } from '@/lib/concertSearch/job';
import { searchSoon } from '@/lib/concertSearch/soon';
import { runDataCheck } from '@/lib/dataSanity';
import { checkDelisted, someFoundChanged } from '@/lib/delisted';
import { copyBackups, someCopyIsDue } from '@/lib/driveBackup/copy';
import { mergeDuplicates } from '@/lib/duplicates';
import { someCalendarWaits, syncCalendars } from '@/lib/googleCalendar/sync';
import { workerEnabled } from '@/lib/ingestSwitch';
import { lookAgain } from '@/lib/lookAgain';
import { ALONE_AFTER_S, runsHere, type Job, type RunResult } from '@/lib/jobRuns';
import { enrichAllArtists, unfinishedSince } from '@/lib/metadataJobs';
import { prisma } from '@/lib/prisma';
import { sendDue } from '@/lib/telegramOutbox';
import { runExchangeRates } from '@/lib/exchangeRates';
import { runEntryRules } from '@/lib/trips/entryRules';
import { tellUsers } from '@/lib/trips/reminders';

const EVERY_MS = 60_000;
const DAY = 24 * 3600;
/** No page for this long: the queue has settled. The pages of a crawl come seconds apart. */
const SETTLED = 60;
/** No page for this long: the crawl is over. One that pauses for longer counts as two. */
const CRAWL_OVER = 15 * 60;
/** Two good runs of a job are at least this far apart, however many pages come. */
const BETWEEN = 10 * 60;
/** After a run that left work behind, after the second one in a row, and so on. */
const WAITS = [30, 60, 120, 240, 360].map((minutes) => minutes * 60);

interface Rule {
  job: Job;
  /** Not before no page has come for this long. */
  quiet: number;
  /** false: it has nothing to do with the pages. They neither start it nor keep it waiting. 'wait': they only do that. */
  pages?: boolean | 'wait';
  /** Also a day after the last good run: single lookups fail, and answers become old. */
  daily?: boolean;
  /** Has something been left to do since its last good run that no page tells of? */
  left?: (since: number) => Promise<boolean>;
  /** It did its work if it ended like this. Without: DONE only. */
  good?: JobOutcome[];
  /** A run that somebody has started doesn't count: it does only a part of the work. */
  scheduledOnly?: boolean;
  /** It can take hours: the others don't wait for it. */
  long?: boolean;
  /** The ones after it wait while it is at work, and for its second try when it went wrong. Not for a third: what never works must not silence the rest. */
  first?: boolean;
  /** false: the ones after it wait. It couldn't begin, a page has just come; or it went wrong. */
  run: () => Promise<unknown>;
}

/** Between two pages. false: one is being stored, or the merge failed. What couldn't be merged (PARTIAL) holds up nobody. */
async function mergeWhatIsDouble(): Promise<boolean> {
  let result: RunResult | null = null;
  const free = await betweenBatches(async () => { result = await mergeDuplicates(); });
  return free && (result as RunResult | null)?.outcome !== 'FAILED';
}

const RULES: Rule[] = [
  { job: 'exchange-rates', quiet: 0, pages: false, daily: true, long: true, run: runExchangeRates },
  { job: 'entry-rules', quiet: 0, pages: false, daily: true, long: true, run: runEntryRules },
  // Each user has a time of their own (DriveBackup.nextAt)
  { job: 'drive-backup', quiet: 0, pages: false, daily: true, long: true, good: ['DONE', 'PARTIAL'], left: () => someCopyIsDue(), run: () => copyBackups() },
  // Each artist once a week
  { job: 'look-again', quiet: 0, pages: false, daily: true, long: true, run: () => lookAgain() },
  // Every day, too: a source that nobody could look at for two weeks has no say any more
  { job: 'delisted', quiet: SETTLED, daily: true, left: someFoundChanged, run: () => checkDelisted() },
  { job: 'coords', quiet: SETTLED, daily: true, long: true, run: fillCityCoords },
  { job: 'metadata', quiet: SETTLED, daily: true, long: true, left: unfinishedSince, run: () => enrichAllArtists('schedule') },
  // The end of a crawl, in this order: nobody is told about a concert twice, and the check sees what is left.
  // What couldn't be merged waits for the next crawl, or for an admin, who merges what they have seen.
  { job: 'duplicates', quiet: CRAWL_OVER, good: ['DONE', 'PARTIAL'], scheduledOnly: true, first: true, run: mergeWhatIsDouble },
  // One that Google refuses has a time of its own (GoogleCalendar.nextAt): the others follow each crawl.
  { job: 'calendar', quiet: CRAWL_OVER, daily: true, good: ['DONE', 'PARTIAL'], left: () => someCalendarWaits(), run: () => syncCalendars() },
  // Every day: the last day to apply for a visa comes without a page, too
  { job: 'news', quiet: CRAWL_OVER, daily: true, run: () => tellUsers().then(() => sendDue()) },
  { job: 'data-sanity', quiet: CRAWL_OVER, run: runDataCheck },
  // Last, after everything a crawl has started. What it stores counts as pages: the jobs above follow it. PARTIAL: out of
  // money or of luck, which the same day won't change. Whom a failed run has asked, the next one doesn't ask again
  { job: 'search', quiet: CRAWL_OVER, pages: 'wait', daily: true, long: true, good: ['DONE', 'PARTIAL'], scheduledOnly: true, run: () => searchDaily() },
];

const nowSec = () => Math.floor(Date.now() / 1000);

/** `soon`: it is at work, or went wrong once and waits for its next try. */
async function isDue({ job, quiet, pages: byPages = true, daily = false, left, good = ['DONE'], scheduledOnly = false }: Rule): Promise<boolean | 'soon'> {
  if (runsHere(job).some(({ scope }) => scope === undefined)) return 'soon';
  const [pages, runs] = await Promise.all([
    byPages ? prisma.ingestBatch.groupBy({ by: ['status'], _max: { finishedAt: true } }) : [], // from the index alone, a row per status
    prisma.jobRun.findMany({
      where: { job, scope: null, ...(scheduledOnly && { startedBy: 'schedule' }) },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: WAITS.length,
      select: { outcome: true, startedAt: true, finishedAt: true },
    }),
  ]);
  const now = nowSec();
  const waiting = pages.some(({ status }) => status === 'PENDING' || status === 'PROCESSING');
  const lastPage = pages.reduce<number | null>((last, { _max: { finishedAt } }) => (finishedAt === null ? last : Math.max(last ?? 0, finishedAt)), null);
  if (waiting || (lastPage !== null && now - lastPage < quiet)) return false;
  const [last] = runs;
  if (!last) return daily || lastPage !== null;
  // Of a process that is gone: sweep() (lib/jobRuns.ts) is about to say so
  if (last.outcome === 'RUNNING') return 'soon';

  const since = now - (last.finishedAt ?? last.startedAt);
  const lastGood = runs.findIndex(({ outcome }) => good.includes(outcome));
  if (lastGood !== 0) {
    const inARow = lastGood < 0 ? runs.length : lastGood;
    // One that was interrupted goes on at once. Not twice: it may be what takes the server down
    return since >= (last.outcome === 'INTERRUPTED' && inARow === 1 ? 0 : WAITS[inARow - 1]) || (inARow === 1 && 'soon');
  }
  if (since < BETWEEN) return false;
  if (byPages !== 'wait' && lastPage !== null && lastPage >= last.startedAt) return true;
  if (daily && now - last.startedAt >= DAY) return true;
  return left ? left(last.startedAt) : false;
}

/** On globalThis: Next.js loads this module again when it changes, during development. */
const state = ((globalThis as { __jobSchedule?: { looking: boolean; timer: NodeJS.Timeout | null } }).__jobSchedule ??= { looking: false, timer: null });

/** Start what is due. Never rejects. `uptime`: how long this process has lived, in seconds. */
export async function startDueJobs(uptime = process.uptime()): Promise<void> {
  if (state.looking || uptime < ALONE_AFTER_S) return; // the process before may still be at work
  state.looking = true;
  try {
    for (const rule of RULES) {
      const due = await isDue(rule);
      if (due === 'soon' && rule.first) return;
      if (due !== true) continue;
      const running = rule.run();
      if (!rule.long && (await running) === false) return;
    }
  } catch (e) {
    console.error('[job=schedule] could not look for what is due, the next try is in a minute:', e);
  } finally {
    state.looking = false;
  }
}

/** The queue first (its retries, and what another process has left), then the jobs that follow it. */
function everyMinute(): void {
  void drainLoop().then(() => startDueJobs());
  void sendDue();
  void searchSoon(); // who has followed somebody just now doesn't wait for the daily search (#350)
}

/** Boot hook (instrumentation.ts). */
export function startSchedule(): void {
  if (!workerEnabled()) {
    console.log('[ingest-worker] disabled (INGEST_WORKER_ENABLED=false): batches are stored, not processed, and no job runs by itself');
    return;
  }
  if (state.timer) return; // survives HMR
  state.timer = setInterval(everyMinute, EVERY_MS);
  state.timer.unref();
  everyMinute();
  console.log('[ingest-worker] started; it looks for work once a minute');
}
