/**
 * Ingest queue worker — drains the durable IngestBatch queue serially.
 *
 * The scraper agent POSTs one batch per scraped page to /api/ingest, which
 * enqueues an IngestBatch row (PENDING) and returns 202 immediately. This worker
 * runs INSIDE the Next.js process and processes batches at its own pace:
 *
 *   claim PENDING (atomic) → its records are stored → DONE (+stats)
 *                          ↘ some records not written: keep only those, with
 *                            reasons → PENDING (retry) | PARTIAL (see ./outcome.ts)
 *                          ↘ the run itself failed: attempts++ → PENDING (retry) | ERROR
 *
 * Why in-process (not a separate service): one home agent, ~250 idempotent msgs/
 * day, single backend — a DB-backed queue + in-process worker is the right-sized
 * best practice (durable across restart, retries, dead-letter, status) with zero
 * new infrastructure. Writes are serial (one batch at a time) which also avoids
 * most races for a new city or artist.
 *
 * HMR-safe: all mutable state lives on globalThis, so Next.js dev module reloads
 * never spawn a second drain loop (same trick as ./state.ts and lib/prisma.ts).
 */
import type { Prisma } from '@prisma/client';
import { writeFile, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { prisma } from '@/lib/prisma';
import { withDeadline } from '@/lib/deadline';
import { PAGE_DEADLINE, writePage } from '@/lib/ingest/page';
import { keepPagesFor, workerEnabled, writesInTypeScript } from '@/lib/ingestSwitch';
import { planBatchUpdate } from './outcome';
import { jobTag } from '@/lib/jobLog';
import { runScript } from '@/lib/runScript';

const MAX_ATTEMPTS = 4; // batch → ERROR (dead-letter) after this many failed tries
const STALE_MS = 5 * 60 * 1000; // a PROCESSING row older than this is presumed orphaned (crash) and reclaimed; a page is given up after 3 min
const DONE_RETENTION_S = 30 * 24 * 3600; // DONE rows (without their payload) are kept this long for status history

/** Old batches are cleared this often. It looks at every one there is, and during a crawl a page comes every few seconds. A test shortens it. */
export const CLEAR_EVERY = { seconds: 3600 };

const state = ((globalThis as { __ingestWorker?: { draining: boolean; clearedAt?: number } }).__ingestWorker ??= { draining: false });

const nowSec = () => Math.floor(Date.now() / 1000);

/** Store the page of a batch, with the writer that is switched on (lib/ingestSwitch.ts). Throws if it wasn't. */
async function storePage(batch: ClaimedBatch): Promise<Record<string, unknown>> {
  const tag = jobTag('ingest', batch.id);
  if (writesInTypeScript()) {
    return withDeadline(PAGE_DEADLINE, (signal) => writePage(JSON.parse(batch.payload), { observedAt: batch.createdAt, tag, signal }));
  }
  const inputPath = join(tmpdir(), `ingest-batch-${batch.id}-${process.pid}.json`);
  try {
    await writeFile(inputPath, batch.payload, 'utf-8'); // payload is already a JSON array string
    return await runIngest(inputPath, tag, batch.createdAt);
  } finally {
    await unlink(inputPath).catch(() => {});
  }
}

/**
 * Run ingest_json.py on a JSON file and resolve its parsed INGEST_RESULT line;
 * rejects if it failed, or hung and was stopped (lib/runScript.ts).
 * Its log lines (stderr) are forwarded to the server log at their own level and
 * tagged `[job=ingest id=<batch id>]` (lib/jobLog.ts); the INGEST_RESULT line on
 * stdout is parsed, not echoed. How much it logs is LOG_LEVEL on the Deployment
 * (DEBUG: per concert, artist and city); INGEST_VERBOSE=1 still forces DEBUG.
 */
async function runIngest(inputPath: string, tag: string, observedAt: number): Promise<Record<string, unknown>> {
  // --observed-at: the records are as of the enqueue time, so a retried (old)
  // batch never overwrites what a later scrape of the same listing wrote.
  const args = ['--input-json', inputPath, '--observed-at', String(observedAt)];
  if (process.env.INGEST_VERBOSE === '1') args.push('--debug');
  const run = await runScript('ingest_json.py', args, { tag, answers: ['INGEST_RESULT '] });
  if (run.code !== 0) throw new Error(`ingest_json.py: ${run.ended}${run.stderrTail ? `: ${run.stderrTail.slice(-800)}` : ''}`);
  if (!run.answer) throw new Error('ingest_json.py produced no INGEST_RESULT line');
  try {
    return JSON.parse(run.answer.slice('INGEST_RESULT '.length));
  } catch {
    throw new Error('ingest_json.py INGEST_RESULT line was not valid JSON');
  }
}

/** Reclaim PROCESSING rows orphaned by a crash/restart so they get retried. */
async function recoverStale(): Promise<void> {
  const cutoff = nowSec() - Math.floor(STALE_MS / 1000);
  const { count } = await prisma.ingestBatch.updateMany({
    where: { status: 'PROCESSING', startedAt: { lt: cutoff } },
    data: { status: 'PENDING' },
  });
  if (count > 0) console.log(`[ingest-worker] reclaimed ${count} stale PROCESSING batch(es)`);
}

/**
 * Atomically claim the oldest PENDING batch not deferred this drain. The
 * updateMany guard (status still PENDING) makes the claim race-safe even if a
 * second drain ever ran. Returns the claimed row or null when none remain.
 */
type ClaimedBatch = { id: number; batchId: string; source: string | null; payload: string; result: string | null; attempts: number; received: number; createdAt: number; startedAt: number };

async function claimNext(deferred: Set<number>): Promise<ClaimedBatch | null> {
  const where = deferred.size > 0
    ? { status: 'PENDING' as const, id: { notIn: [...deferred] } }
    : { status: 'PENDING' as const };
  const cand = await prisma.ingestBatch.findFirst({ where, orderBy: { createdAt: 'asc' }, select: { id: true } });
  if (!cand) return null;
  const startedAt = nowSec();
  const claim = await prisma.ingestBatch.updateMany({
    where: { id: cand.id, status: 'PENDING' },
    data: { status: 'PROCESSING', startedAt },
  });
  if (claim.count !== 1) return claimNext(deferred); // lost the race — try the next one
  const batch = await prisma.ingestBatch.findUnique({
    where: { id: cand.id },
    select: { id: true, batchId: true, source: true, payload: true, result: true, attempts: true, received: true, createdAt: true },
  });
  return batch && { ...batch, startedAt };
}

/**
 * Write what became of a batch, unless it is no longer ours: the row must still
 * carry the startedAt of our own claim. Otherwise another process took it back
 * (recoverStale) and it is that one's to complete; false then, and nothing changed.
 */
async function complete(batch: ClaimedBatch, data: Prisma.IngestBatchUpdateManyMutationInput): Promise<boolean> {
  const { count } = await prisma.ingestBatch.updateMany({
    where: { id: batch.id, status: 'PROCESSING', startedAt: batch.startedAt },
    data,
  });
  if (count === 0) console.warn(`[ingest-worker] batch ${batch.id} was taken over by another run: its outcome is not ours to write`);
  return count > 0;
}

async function processBatch(batch: ClaimedBatch, deferred: Set<number>): Promise<void> {
  const label = batch.source || batch.batchId;
  const retry = batch.attempts ? ` (attempt ${batch.attempts + 1}/${MAX_ATTEMPTS})` : '';
  console.log(`[ingest-worker] ▶ batch ${batch.id} [${label}] — ${batch.received} concert(s)${retry}`);
  try {
    const result = await storePage(batch);
    // Whatever was written stays written; records that weren't stay in the row
    // with their reasons (see ./outcome.ts). A malformed result throws → the
    // whole batch is retried below, payload intact.
    const update = planBatchUpdate({
      result, payload: batch.payload, attempts: batch.attempts, maxAttempts: MAX_ATTEMPTS, now: nowSec(),
      // With a result it holds only what an earlier run couldn't write, also after /api/ingest/retry
      keepPage: keepPagesFor() > 0 && batch.result === null,
    });
    const ours = await complete(batch, update);
    if (!ours) return;
    const totals = `received=${result.received ?? '?'} new=${result.new ?? '?'} updated=${result.concerts_updated ?? '?'} (total ${result.before ?? '?'}→${result.after ?? '?'})${result.skipped ? ` skipped=${result.skipped} (no lineup yet)` : ''}`;
    if (update.status === 'DONE') {
      console.log(`[ingest-worker] ✓ batch ${batch.id} [${label}] done — ${totals}`);
    } else {
      if (update.status === 'PENDING') deferred.add(batch.id); // retry the failed records on a later drain
      const next = update.status === 'PENDING'
        ? `will retry ${update.received} record(s) (attempt ${update.attempts}/${MAX_ATTEMPTS})`
        : `${update.received} record(s) kept as PARTIAL — fix the cause, then POST /api/ingest/retry`;
      console.error(`[ingest-worker] ⚠ batch ${batch.id} [${label}] ${totals} — ${update.error} → ${next}`);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const attempts = batch.attempts + 1;
    const dead = attempts >= MAX_ATTEMPTS;
    const ours = await complete(batch, {
      status: dead ? 'ERROR' : 'PENDING',
      attempts,
      error: message.slice(0, 1000),
      startedAt: null,
      finishedAt: dead ? nowSec() : null,
    });
    if (!ours) return;
    if (!dead) deferred.add(batch.id); // retry on a later drain, not in a hot loop
    console.error(`[ingest-worker] batch ${batch.id} failed (attempt ${attempts}/${MAX_ATTEMPTS})${dead ? ' → ERROR' : ' → will retry'}: ${message}`);
  }
}

/** Delete the batches nobody reads any more, and the pages that aren't kept longer (INGEST_KEEP_PAYLOAD_DAYS). */
async function clearOld(): Promise<void> {
  await prisma.ingestBatch.deleteMany({ where: { status: 'DONE', finishedAt: { lt: nowSec() - DONE_RETENTION_S } } });
  await prisma.ingestBatch.updateMany({
    where: { status: 'DONE', payload: { not: '' }, finishedAt: { lte: nowSec() - keepPagesFor() } },
    data: { payload: '' },
  });
}

/** Do `work` while no batch is being written: those that come meanwhile wait. false: one is, and nothing was done. */
export async function betweenBatches(work: () => Promise<unknown>): Promise<boolean> {
  if (state.draining) return false;
  state.draining = true;
  try {
    await work();
  } finally {
    state.draining = false;
    kickWorker();
  }
  return true;
}

/** Drain the queue to empty. Idempotent: a second call no-ops while draining. */
export async function drainLoop(): Promise<void> {
  if (state.draining) return;
  state.draining = true;
  try {
    await recoverStale();
    const deferred = new Set<number>();
    let processed = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const batch = await claimNext(deferred);
      if (!batch) break;
      await processBatch(batch, deferred);
      processed += 1;
    }
    if (processed > 0) {
      console.log(`[ingest-worker] drain pass complete — ${processed} batch(es) processed`);
      if (nowSec() - (state.clearedAt ?? 0) >= CLEAR_EVERY.seconds) {
        await clearOld();
        state.clearedAt = nowSec();
      }
    }
  } catch (e) {
    console.error('[ingest-worker] drain loop error:', e);
  } finally {
    state.draining = false;
  }
}

/** Kick the worker (event-driven, called by the route after enqueue). Non-blocking. */
export function kickWorker(): void {
  if (!workerEnabled()) return;
  drainLoop().catch((e) => console.error('[ingest-worker] kick failed:', e));
}
