/**
 * How the background jobs are doing (#65): their last runs (JobRun, lib/jobRuns.ts) and how much
 * waits for the next one. For /admin/ingest and the metrics.
 */
import type { JobRun, Prisma } from '@prisma/client';
import { withoutCoords } from '@/lib/cityCoords';
import type { JobProgress } from '@/lib/jobProgress';
import { JOBS, lastGoodRun, runsHere, type Job } from '@/lib/jobRuns';
import { withoutMbid } from '@/lib/metadata/mbids';
import { prisma } from '@/lib/prisma';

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

/** The same rows the job would take. */
async function waitingFor(job: Job, now: number): Promise<number | null> {
  if (job === 'metadata') return prisma.artist.count({ where: withoutMbid(now) });
  if (job === 'coords') return prisma.cityMapping.count({ where: withoutCoords(now) });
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
      const [last, lastGood, waiting] = await Promise.all([lastRun({ job, scope: null }), lastGoodRun(job), waitingFor(job, now)]);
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
