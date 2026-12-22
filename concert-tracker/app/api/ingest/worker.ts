/**
 * Ingest queue worker — drains the durable IngestBatch queue serially.
 *
 * The scraper agent POSTs one batch per scraped page to /api/ingest, which
 * enqueues an IngestBatch row (PENDING) and returns 202 immediately. This worker
 * runs INSIDE the Next.js process and processes batches at its own pace:
 *
 *   claim PENDING (atomic) → ingest_json.py on its payload → DONE (+stats)
 *                          ↘ some records not written: keep only those, with
 *                            reasons → PENDING (retry) | PARTIAL (see ./outcome.ts)
 *                          ↘ the run itself failed: attempts++ → PENDING (retry) | ERROR
 *
 * Why in-process (not a separate service): one home agent, ~250 idempotent msgs/
 * day, single backend — a DB-backed queue + in-process worker is the right-sized
 * best practice (durable across restart, retries, dead-letter, status) with zero
 * new infrastructure. Writes are serial (one batch at a time) which also avoids
 * the concurrent city-creation races in the Python writer.
 *
 * HMR-safe: all mutable state lives on globalThis, so Next.js dev module reloads
 * never spawn a second drain loop (same trick as ./state.ts and lib/prisma.ts).
 */
import { spawn } from 'child_process';
import { writeFile, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { prisma } from '@/lib/prisma';
import { workerEnabled } from '@/lib/ingestSwitch';
import { checkDelisted } from '@/lib/delisted';
import { announceNewConcerts } from '@/lib/newsDigest';
import { sendDue } from '@/lib/telegramOutbox';
import { planBatchUpdate } from './outcome';
import { createLineForwarder, forwardJob, jobTag, logJobExit, EXIT_PARTIAL } from '@/lib/jobLog';

// The image's paths; the tests run the scripts of their checkout (as lib/placeSearch.ts does)
const SCRIPTS_DIR = process.env.SCRIPTS_DIR ?? '/app/scripts';
const PYTHON = process.env.PYTHON_BIN ?? 'python3';
const MAX_ATTEMPTS = 4; // batch → ERROR (dead-letter) after this many failed tries
const STALE_MS = 10 * 60 * 1000; // a PROCESSING row older than this is presumed orphaned (crash) and reclaimed
const SAFETY_INTERVAL_MS = 60 * 1000; // periodic kick: catches retries + batches enqueued while the worker was idle
const METADATA_DEBOUNCE_MS = 20 * 1000; // run fetch_metadata.py once, this long after the queue settles
const SANITY_QUIET_MS = 15 * 60 * 1000; // no batch for this long: the crawl is over (its pages come seconds apart)
const DONE_RETENTION_S = 30 * 24 * 3600; // DONE rows (payload already cleared) are kept this long for status history

interface WorkerState {
  draining: boolean;
  ingestedSinceCheck?: boolean; // a batch was ingested since the last look for vanished concerts
  newSinceMeta: boolean; // a batch added new concerts since the last metadata run → schedule one
  metaTimer: NodeJS.Timeout | null;
  interval: NodeJS.Timeout | null;
  sanityTimer?: NodeJS.Timeout | null;
  telegramTimer?: NodeJS.Timeout | null;
  // A pass that exited EXIT_PARTIAL (a provider failed; nothing stored for those
  // rows) is run again later, a bounded number of times in a row (by job name).
  partialRetries?: Record<string, { timer: NodeJS.Timeout | null; count: number }>;
}

const g = globalThis as unknown as { __ingestWorker?: WorkerState };
const state: WorkerState =
  g.__ingestWorker ??
  (g.__ingestWorker = { draining: false, newSinceMeta: false, metaTimer: null, interval: null });

const nowSec = () => Math.floor(Date.now() / 1000);

/**
 * Run ingest_json.py on a JSON file and resolve its parsed INGEST_RESULT line.
 * Its log lines (stderr) are forwarded to the server log at their own level and
 * tagged `[job=ingest id=<batch id>]` (lib/jobLog.ts); the INGEST_RESULT line on
 * stdout is parsed, not echoed. How much it logs is LOG_LEVEL on the Deployment
 * (DEBUG: per concert, artist and city); INGEST_VERBOSE=1 still forces DEBUG.
 */
function runIngest(inputPath: string, tag: string, observedAt: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    // --observed-at: the records are as of the enqueue time, so a retried (old)
    // batch never overwrites what a later scrape of the same listing wrote.
    const argv = ['-u', `${SCRIPTS_DIR}/ingest_json.py`, '--input-json', inputPath, '--observed-at', String(observedAt)];
    if (process.env.INGEST_VERBOSE === '1') argv.push('--debug');
    const proc = spawn(PYTHON, argv, { cwd: SCRIPTS_DIR });
    let stdout = '';
    let stderrTail = '';

    const out = createLineForwarder(tag, { skip: (l) => l.startsWith('INGEST_RESULT ') });
    const err = createLineForwarder(tag);
    proc.stdout.on('data', (d) => { const s = d.toString(); stdout += s; out.push(s); });
    proc.stderr.on('data', (d) => { const s = d.toString(); stderrTail = (stderrTail + s).slice(-2000); err.push(s); });

    proc.on('error', reject);
    proc.on('close', (code) => {
      out.end();
      err.end();
      if (code !== 0) return reject(new Error(`ingest_json.py exited ${code}: ${stderrTail.slice(-800)}`));
      const line = stdout.split('\n').find((l) => l.startsWith('INGEST_RESULT '));
      if (!line) return reject(new Error('ingest_json.py produced no INGEST_RESULT line'));
      try {
        resolve(JSON.parse(line.slice('INGEST_RESULT '.length)));
      } catch {
        reject(new Error('ingest_json.py INGEST_RESULT line was not valid JSON'));
      }
    });
  });
}

/**
 * Spawn a Python enrichment pass with its output forwarded (lib/jobLog.ts), so
 * its progress and failures are visible at their level. Fire-and-forget: it
 * never blocks the drain, and if the server restarts the child dies, which is
 * fine because these passes are idempotent/resumable (they re-select the work
 * that still needs doing on the next run).
 */
function spawnStreamed(
  script: string,
  job: string,
  onClose?: (code: number | null) => void,
  okCodes: Record<number, string> = {},
): void {
  const tag = jobTag(job);
  try {
    const proc = spawn(PYTHON, ['-u', `${SCRIPTS_DIR}/${script}`], { cwd: SCRIPTS_DIR });
    forwardJob(proc, tag);
    proc.on('error', (e) => console.error(`${tag} spawn error:`, e));
    proc.on('close', (code) => {
      logJobExit(tag, code, console, okCodes);
      onClose?.(code);
    });
  } catch (e) {
    console.error(`[ingest-worker] failed to spawn ${script}:`, e);
  }
}

const BACKFILL_MORE_REMAIN = 10; // backfill exit code: hit --limit, more rows still need coords
const PARTIAL_RETRY_MS = 30 * 60 * 1000; // rerun a pass that exited EXIT_PARTIAL this much later
const MAX_PARTIAL_RETRIES = 4; // ...at most this many times in a row; new concerts start it again anyway

/**
 * After a pass exits, decide whether to run it again later. EXIT_PARTIAL means
 * a provider (MusicBrainz, Fanart, Last.fm, Nominatim) failed and those rows
 * were left for a later run: schedule one retry PARTIAL_RETRY_MS out, at most
 * MAX_PARTIAL_RETRIES in a row. A provider in cooldown makes the retry exit
 * quickly, so a long outage costs a few short runs, not a hot loop.
 */
function retryIfPartial(job: string, code: number | null, run: () => void): void {
  const retries = (state.partialRetries ??= {});
  const r = (retries[job] ??= { timer: null, count: 0 });
  if (code !== EXIT_PARTIAL) {
    if (code === 0 || code === BACKFILL_MORE_REMAIN) r.count = 0;
    return;
  }
  if (r.timer) return; // one already pending
  if (r.count >= MAX_PARTIAL_RETRIES) {
    console.warn(`[ingest-worker] ${job}: still failing after ${r.count} retries; the next ingest runs it again`);
    r.count = 0;
    return;
  }
  r.count += 1;
  console.log(`[ingest-worker] ${job}: retrying in ${PARTIAL_RETRY_MS / 60000} min (${r.count}/${MAX_PARTIAL_RETRIES})`);
  r.timer = setTimeout(() => { r.timer = null; run(); }, PARTIAL_RETRY_MS);
  r.timer.unref?.();
}

/** Global metadata enrichment (MBID repair + images, via MusicBrainz/Fanart). */
function spawnMetadataRefresh(): void {
  console.log('[ingest-worker] queue drained — running fetch_metadata.py (MBID repair + images)');
  spawnStreamed('fetch_metadata.py', 'metadata', (code) => retryIfPartial('metadata', code, spawnMetadataRefresh));
}

/**
 * Backfill coordinates for the city mappings the async ingest stored offline.
 * Ingest itself never geocodes (so it never hits a rate limit); this single,
 * self-excluding, ~1 req/s pass attaches coordinates afterward. The pass is
 * --limit-bounded, so if it exits BACKFILL_MORE_REMAIN we run it again to drain
 * the whole backlog over bounded, resumable chunks. When Nominatim fails it exits
 * EXIT_PARTIAL instead (never "more remain"), and retryIfPartial runs it later.
 */
function spawnCoordBackfill(): void {
  console.log('[ingest-worker] queue settled — running coordinate backfill');
  spawnStreamed('backfill_city_coords.py', 'coord-backfill', (code) => {
    if (code === BACKFILL_MORE_REMAIN) spawnCoordBackfill();
    retryIfPartial('coord-backfill', code, spawnCoordBackfill);
  }, { [BACKFILL_MORE_REMAIN]: 'more rows remain, next pass starts' });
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
type ClaimedBatch = { id: number; batchId: string; source: string | null; payload: string; attempts: number; received: number; createdAt: number };

async function claimNext(deferred: Set<number>): Promise<ClaimedBatch | null> {
  const where = deferred.size > 0
    ? { status: 'PENDING' as const, id: { notIn: [...deferred] } }
    : { status: 'PENDING' as const };
  const cand = await prisma.ingestBatch.findFirst({ where, orderBy: { createdAt: 'asc' }, select: { id: true } });
  if (!cand) return null;
  const claim = await prisma.ingestBatch.updateMany({
    where: { id: cand.id, status: 'PENDING' },
    data: { status: 'PROCESSING', startedAt: nowSec() },
  });
  if (claim.count !== 1) return claimNext(deferred); // lost the race — try the next one
  return prisma.ingestBatch.findUnique({
    where: { id: cand.id },
    select: { id: true, batchId: true, source: true, payload: true, attempts: true, received: true, createdAt: true },
  });
}

async function processBatch(batch: ClaimedBatch, deferred: Set<number>): Promise<void> {
  const label = batch.source || batch.batchId;
  const inputPath = join(tmpdir(), `ingest-batch-${batch.id}-${process.pid}.json`);
  const retry = batch.attempts ? ` (attempt ${batch.attempts + 1}/${MAX_ATTEMPTS})` : '';
  console.log(`[ingest-worker] ▶ batch ${batch.id} [${label}] — ${batch.received} concert(s)${retry}`);
  try {
    await writeFile(inputPath, batch.payload, 'utf-8'); // payload is already a JSON array string
    const result = await runIngest(inputPath, jobTag('ingest', batch.id), batch.createdAt);
    // Whatever was written stays written; records that weren't stay in the row
    // with their reasons (see ./outcome.ts). A malformed result throws → the
    // whole batch is retried below, payload intact.
    const update = planBatchUpdate({
      result, payload: batch.payload, attempts: batch.attempts, maxAttempts: MAX_ATTEMPTS, now: nowSec(),
    });
    await prisma.ingestBatch.update({ where: { id: batch.id }, data: update });
    state.ingestedSinceCheck = true;
    if (typeof result.new === 'number' && result.new > 0) state.newSinceMeta = true;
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
    await prisma.ingestBatch.update({
      where: { id: batch.id },
      data: {
        status: dead ? 'ERROR' : 'PENDING',
        attempts,
        error: message.slice(0, 1000),
        startedAt: null,
        finishedAt: dead ? nowSec() : null,
      },
    });
    if (!dead) deferred.add(batch.id); // retry on a later drain, not in a hot loop
    console.error(`[ingest-worker] batch ${batch.id} failed (attempt ${attempts}/${MAX_ATTEMPTS})${dead ? ' → ERROR' : ' → will retry'}: ${message}`);
  } finally {
    await unlink(inputPath).catch(() => {});
  }
}

/**
 * Once the queue has been quiet for METADATA_DEBOUNCE_MS: look for concerts that
 * vanished from the source, and run fetch_metadata.py if there are new ones.
 */
function scheduleAfterDrain(): void {
  if (!state.newSinceMeta && !state.ingestedSinceCheck) return;
  if (state.metaTimer) clearTimeout(state.metaTimer);
  state.metaTimer = setTimeout(async () => {
    state.metaTimer = null;
    // Only run if the queue is genuinely idle (nothing PENDING/PROCESSING).
    const busy = await prisma.ingestBatch.count({ where: { status: { in: ['PENDING', 'PROCESSING'] } } });
    if (busy > 0) { kickWorker(); return; } // more arrived — let the drain reschedule us
    if (state.ingestedSinceCheck) {
      state.ingestedSinceCheck = false;
      await checkDelisted();
    }
    if (!state.newSinceMeta) return;
    state.newSinceMeta = false;
    spawnCoordBackfill(); // attach coordinates the offline ingest deferred (Nominatim)
    spawnMetadataRefresh(); // MBID repair + images (MusicBrainz/Fanart) — different APIs, safe to overlap
  }, METADATA_DEBOUNCE_MS);
}

const SANITY_FINDINGS = 5; // data_sanity_report.py exit code: some records look wrong

/**
 * Once per crawl, SANITY_QUIET_MS after its last batch: tell the users what it brought for them, and
 * report records that look wrong (data_sanity_report.py). A crawl that pauses for longer counts as two.
 * `restarted`: no batch came yet, but the one before the restart may not have been announced.
 */
function scheduleCrawlEnd(restarted = false): void {
  if (state.sanityTimer) clearTimeout(state.sanityTimer);
  state.sanityTimer = setTimeout(() => {
    state.sanityTimer = null;
    void announceNewConcerts().then(sendInTelegram);
    if (restarted) return;
    spawnStreamed('data_sanity_report.py', 'data-sanity', undefined, { [SANITY_FINDINGS]: 'some records look wrong, listed above' });
  }, SANITY_QUIET_MS);
  state.sanityTimer.unref?.();
}

/** Send what is due in Telegram, and come back when the next try is. */
async function sendInTelegram(): Promise<void> {
  if (state.telegramTimer) clearTimeout(state.telegramTimer);
  state.telegramTimer = null;
  const next = await sendDue();
  if (next === null || state.telegramTimer) return;
  state.telegramTimer = setTimeout(() => void sendInTelegram(), Math.max(60, next - nowSec()) * 1000);
  state.telegramTimer.unref?.();
}

/** Drain the queue to empty, then (debounced) trigger metadata. Idempotent: a second call no-ops while draining. */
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
      scheduleCrawlEnd(); // each batch puts it off again, however long the pass
      processed += 1;
    }
    if (processed > 0) {
      console.log(`[ingest-worker] drain pass complete — ${processed} batch(es) processed`);
      await prisma.ingestBatch.deleteMany({
        where: { status: 'DONE', finishedAt: { lt: nowSec() - DONE_RETENTION_S } },
      });
    }
    scheduleAfterDrain();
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

/** Boot hook (from instrumentation.ts): reclaim stale work, drain once, and arm a safety interval. */
export function startWorker(): void {
  if (!workerEnabled()) {
    console.log('[ingest-worker] disabled (INGEST_WORKER_ENABLED=false): batches are stored, not processed');
    return;
  }
  if (state.interval) return; // already armed (survives HMR)
  state.interval = setInterval(() => kickWorker(), SAFETY_INTERVAL_MS);
  if (typeof state.interval.unref === 'function') state.interval.unref();
  scheduleCrawlEnd(true);
  void sendInTelegram(); // what the last process didn't get to
  kickWorker();
  console.log('[ingest-worker] started (safety interval armed)');
}
