/**
 * A row for every run of a background job: when, how it ended and why (#65, `JobRun`). The admin
 * page and the metrics read them (lib/jobHealth.ts). Nothing here decides when a job runs.
 *
 * A row is RUNNING until its run ends. One whose process is gone has nobody to end it: another
 * process finds it and calls it INTERRUPTED (sweep).
 *
 * Server only.
 */
import type { JobOutcome } from '@prisma/client';
import { EXIT_BUSY, EXIT_PARTIAL, endedWell, logJobExit, redact, stripAnsi } from '@/lib/jobLog';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { runScript, type Script, type ScriptOptions, type ScriptRun } from '@/lib/runScript';

export const JOBS = ['metadata', 'coords', 'delisted', 'data-sanity', 'flights', 'spotify'] as const;
export type Job = (typeof JOBS)[number];

export interface RunOf {
  job: Job;
  /** What it is limited to: "artist-123", "u1". Without: everything that is due. */
  scope?: string;
  /** `user`: somebody pressed a button or changed something, and it runs for that. */
  startedBy: 'schedule' | 'user';
}

export interface RunResult {
  outcome: Extract<JobOutcome, 'DONE' | 'PARTIAL' | 'FAILED'>;
  exitCode?: number | null;
  /** What it did, for a person to read. */
  summary?: string | null;
  /** What went wrong. A run can be DONE and still have found something a person must look at. */
  error?: string | null;
}

const KEEP_S = 30 * 24 * 3600;
/**
 * In a rollout the old process and the new one run side by side, for 3 min at most: 2 for the new
 * one to become ready, 1 for the old one to exit. So a process that is older than this is alone,
 * and a row that is older than this isn't the newcomer's.
 */
const ALONE_AFTER_S = 5 * 60;
/** No run takes as long: the longest deadline of a script is 3 h (lib/runScript.ts). */
const LONGEST_S = 4 * 3600;
const SWEEP_EVERY_MS = 60_000;
/** When the database doesn't take the end of a run, it is tried again after these. */
const TRY_AGAIN_S = [1, 10, 60, 300];

/** The unfinished runs of this process. On globalThis: the start-up hook and the routes are separate bundles, each with its own copy of this module. */
const state = ((globalThis as { __jobRuns?: { own: Set<number>; timer: NodeJS.Timeout | null } }).__jobRuns ??= { own: new Set(), timer: null });

const nowSec = () => Math.floor(Date.now() / 1000);
/** What an error says, in one line. Prisma's begin with the call that failed: that is in the log. */
const reason = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^\s*Invalid `[^`]*` invocation:/, '').replace(/\s+/g, ' ').trim();

/** Fit for the column and for a page: without credentials, and never cut in the middle of a character. */
function clean(text: string | null | undefined, max: number): string | null {
  const whole = redact(stripAnsi(text ?? '')).toWellFormed().trim();
  return Array.from(whole).slice(0, max).join('') || null;
}

/**
 * Do `work` and write down what came of it. Never rejects: a job that throws has FAILED. It also
 * runs when the database can't take the row. The caller goes on as soon as the work is over.
 */
export async function recordRun({ job, scope, startedBy }: RunOf, work: () => Promise<RunResult>): Promise<void> {
  const start = { job, scope: scope ?? null, startedBy, startedAt: nowSec() };
  let id: number | null = null;
  try {
    ({ id } = await prisma.jobRun.create({ data: start, select: { id: true } }));
    state.own.add(id);
  } catch (e) {
    console.error(`[job-runs] ${job}: could not note its start: ${reason(e)}`);
  }
  let result: RunResult;
  try {
    result = await work();
  } catch (e) {
    console.error(`[job=${job}] failed:`, e);
    result = { outcome: 'FAILED', error: reason(e) };
  }
  void writeEnd(id, start, {
    outcome: result.outcome,
    exitCode: result.exitCode ?? null,
    finishedAt: nowSec(),
    summary: clean(result.summary, 500),
    error: clean(result.error, 1000),
  });
}

type Start = { job: Job; scope: string | null; startedBy: string; startedAt: number };
type End = { outcome: JobOutcome; exitCode: number | null; finishedAt: number; summary: string | null; error: string | null };

/** The end of a run, also when the database is away for a moment. After the last try the row is one for sweep(). */
async function writeEnd(id: number | null, start: Start, end: End): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      if (id === null) {
        await prisma.jobRun.create({ data: { ...start, ...end } });
      } else {
        const own = id;
        const { count } = await retryWrite(() => prisma.jobRun.updateMany({ where: { id: own, outcome: 'RUNNING' }, data: end }));
        if (count === 0) console.warn(`[job-runs] ${start.job}: run ${id} counts as interrupted already, though it ended as ${end.outcome}`);
      }
      break;
    } catch (e) {
      const wait = TRY_AGAIN_S[attempt];
      console.error(`[job-runs] ${start.job}: could not note its end (${end.outcome}), ${wait ? `next try in ${wait} s` : 'giving up'}: ${reason(e)}`);
      if (!wait) break;
      await new Promise<void>((resolve) => { setTimeout(resolve, wait * 1000).unref(); });
    }
  }
  if (id !== null) state.own.delete(id);
  await deleteOld(start.job).catch((e) => console.error(`[job-runs] ${start.job}: could not delete old rows: ${reason(e)}`));
}

/** The last good run stays, however old: how long ago that was is what one wants to know when none works any more. */
async function deleteOld(job: Job): Promise<void> {
  const good = await lastGoodRun(job);
  await prisma.jobRun.deleteMany({
    where: { job, startedAt: { lt: nowSec() - KEEP_S }, outcome: { not: 'RUNNING' }, ...(good && { id: { not: good.id } }) },
  });
}

/** The newest run over everything that is due that did its work. */
export const lastGoodRun = (job: Job) =>
  prisma.jobRun.findFirst({ where: { job, scope: null, outcome: 'DONE' }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }] });

/**
 * Rows of runs that no process works on any more become INTERRUPTED. Theirs is gone: a release, a
 * crash, a power cut. Or it is this one, and the run can't still be going.
 * `uptime`: how long this process has lived, in seconds.
 */
export async function sweep(now = nowSec(), uptime = process.uptime()): Promise<number> {
  if (uptime < ALONE_AFTER_S) return 0; // the one before may still be at work
  const { count } = await retryWrite(() => prisma.jobRun.updateMany({
    where: {
      outcome: 'RUNNING',
      OR: [
        { startedAt: { lt: now - ALONE_AFTER_S }, id: { notIn: [...state.own] } },
        { startedAt: { lt: now - LONGEST_S } },
      ],
    },
    data: { outcome: 'INTERRUPTED', finishedAt: now },
  }));
  if (count > 0) console.warn(`[job-runs] ${count} run(s) were interrupted: their process is gone`);
  return count;
}

/** Boot hook (instrumentation.ts). On every server: a copy of production's database brings its RUNNING rows along. */
export function startSweeping(): void {
  if (state.timer) return; // survives HMR
  state.timer = setInterval(() => {
    sweep().catch((e) => console.error(`[job-runs] could not look for interrupted runs: ${reason(e)}`));
  }, SWEEP_EVERY_MS);
  state.timer.unref();
}

/** The line in which a script says what it did (scripts/utils/job_result.py). */
const RESULT = 'JOB_RESULT ';

/** What the row of a script's run says. `okCodes`: exit codes of its own that are no failure. */
export function resultOf(run: ScriptRun, okCodes: Record<number, string> = {}): RunResult {
  let said: { summary?: string | null; error?: string | null } | null = null;
  try {
    said = JSON.parse(run.answer.slice(RESULT.length));
  } catch { /* it ended before it could say anything */ }
  const { code } = run;
  // Python itself exits with 2 when there is no such file: without its own words it is no answer of the script's
  const partial = said !== null && !run.timedOut && (code === EXIT_PARTIAL || code === EXIT_BUSY);
  const outcome = endedWell(code, okCodes) ? 'DONE' : partial ? 'PARTIAL' : 'FAILED';
  const lastWords = run.stderrTail.trim().split('\n').pop();
  return {
    outcome,
    exitCode: code,
    summary: said?.summary,
    error: said?.error ?? (outcome === 'DONE' ? null : [run.ended, lastWords].filter(Boolean).join('; last line: ')),
  };
}

/** Run a script in the background: its output in the server log, its outcome in a row. */
export async function runJob(
  script: Script,
  args: string[],
  { okCodes, job, scope, startedBy, ...opts }: RunOf & Omit<ScriptOptions, 'answers'> & { okCodes?: Record<number, string> },
): Promise<ScriptRun> {
  let run!: ScriptRun; // runScript() never rejects
  await recordRun({ job, scope, startedBy }, async () => {
    run = await runScript(script, args, { ...opts, answers: [RESULT] });
    if (run.code === null) console.error(`${opts.tag} failed (${run.ended})`);
    else logJobExit(opts.tag, run.code, console, okCodes);
    return resultOf(run, okCodes);
  });
  return run;
}
