/**
 * How the background jobs are doing (#65): their last runs (JobRun, lib/jobRuns.ts) and how much
 * waits for the next one. For /admin/ingest and the metrics.
 */
import type { JobRun, Prisma } from '@prisma/client';
import { EXIT_BUSY } from '@/lib/jobLog';
import type { JobProgress } from '@/lib/jobProgress';
import { JOBS, lastGoodRun, runsHere, type Job } from '@/lib/jobRuns';
import { prisma } from '@/lib/prisma';

/** An artist or a city its source doesn't know is asked about again after this: MBID_RECHECK_SECONDS and COORDS_RECHECK_SECONDS of the scripts. */
const RECHECK_S = 30 * 24 * 3600;

export interface Running extends JobRun {
  /** This process runs it. Else a restart has ended it, or is about to, and sweep() says so in a few minutes. */
  here: boolean;
  progress: JobProgress | null;
}

export interface JobStatus {
  job: Job;
  /** The runs for one artist or one user, apart: they say nothing about the job over everything that is due. */
  limited: boolean;
  /** The newest one that ended, however it did. */
  last: JobRun | null;
  /** The newest that did its work; not told of limited ones, each of them is about something else. */
  lastGood: JobRun | null;
  /** The oldest one at work here. Without any: one that a restart has left behind. */
  running: Running | null;
  /** What is due and not looked up yet. null: this job has no such count. */
  waiting: number | null;
}

/** The newest run that ended. */
const lastRun = (where: Prisma.JobRunWhereInput) =>
  prisma.jobRun.findFirst({ where: { ...where, outcome: { not: 'RUNNING' } }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }] });
/** One that found another at work did nothing, so it isn't the job's last. SQL's `<>` alone would leave out those without an exit code, too. */
const notBusy: Prisma.JobRunWhereInput = { OR: [{ exitCode: null }, { exitCode: { not: EXIT_BUSY } }] };

/** The same rows the scripts would take: needs_mbid_lookup() in fetch_metadata.py, pending_coords_filter() in backfill_city_coords.py. */
async function waitingFor(job: Job, now: number): Promise<number | null> {
  const before = now - RECHECK_S;
  if (job === 'metadata') {
    return prisma.artist.count({
      where: { AND: [{ OR: [{ mbid: null }, { mbid: '' }] }, { OR: [{ mbidCheckedAt: null }, { mbidCheckedAt: { lt: before } }] }] },
    });
  }
  if (job === 'coords') {
    return prisma.cityMapping.count({ where: { latitude: null, OR: [{ coordsCheckedAt: null }, { coordsCheckedAt: { lt: before } }] } });
  }
  return null;
}

export async function jobHealth(now = Math.floor(Date.now() / 1000)): Promise<JobStatus[]> {
  const rows = await prisma.jobRun.findMany({ where: { outcome: 'RUNNING' }, orderBy: [{ startedAt: 'asc' }, { id: 'asc' }] });
  const running = rows.map((row): Running => {
    const own = runsHere(row.job as Job).find((run) => run.id === row.id);
    return { ...row, here: own !== undefined, progress: own?.progress ?? null };
  }).sort((a, b) => Number(b.here) - Number(a.here));
  const [jobs, lastLimited] = await Promise.all([
    Promise.all(JOBS.map(async (job): Promise<JobStatus> => {
      const [last, lastGood, waiting] = await Promise.all([lastRun({ job, scope: null, ...notBusy }), lastGoodRun(job), waitingFor(job, now)]);
      return { job, limited: false, last, lastGood, waiting, running: running.find((r) => r.job === job && r.scope === null) ?? null };
    })),
    lastRun({ job: 'metadata', scope: { not: null } }),
  ]);
  const limited: JobStatus = {
    job: 'metadata', limited: true, last: lastLimited, lastGood: null, waiting: null,
    running: running.find((r) => r.job === 'metadata' && r.scope !== null) ?? null,
  };
  return jobs.flatMap((j) => (j.job === 'metadata' ? [j, limited] : [j]));
}
