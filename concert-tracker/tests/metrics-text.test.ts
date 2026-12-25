/** Prometheus text for the ingest queue and the background jobs (lib/metricsText.ts). No database. */
import type { JobRun } from '@prisma/client';
import type { JobStatus } from '../lib/jobHealth';
import { renderIngestMetrics, renderJobMetrics, renderSearchMetrics } from '../lib/metricsText';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}

const base = {
  counts: {}, oldestPendingCreatedAt: null, oldestProcessingStartedAt: null,
  lastDoneAt: null, lastFailureAt: null, now: 1000, version: '1.2.3',
};

const empty = renderIngestMetrics(base);
check(empty.endsWith('\n'), 'ends with a newline');
for (const s of ['PENDING', 'PROCESSING', 'DONE', 'PARTIAL', 'ERROR']) {
  check(empty.includes(`concert_ingest_batches{status="${s}"} 0`), `empty: ${s} present as 0`);
}
check(empty.includes('concert_ingest_oldest_pending_age_seconds 0\n'), 'empty: pending age 0');
check(empty.includes('concert_ingest_oldest_processing_age_seconds 0\n'), 'empty: processing age 0');
check(!empty.includes('concert_ingest_last_done_timestamp_seconds '), 'empty: last-done sample omitted');
check(!empty.includes('concert_ingest_last_failure_timestamp_seconds '), 'empty: last-failure sample omitted');
check(empty.includes('concert_up 1\n') && empty.includes('concert_build_info{version="1.2.3"} 1\n'), 'up and build info');
check(empty.includes('# HELP concert_ingest_batches ') && empty.includes('# TYPE concert_ingest_batches gauge'), 'HELP and TYPE lines');

const full = renderIngestMetrics({
  ...base, counts: { PENDING: 3, DONE: 40, ERROR: 1 },
  oldestPendingCreatedAt: 940, oldestProcessingStartedAt: 990, lastDoneAt: 900, lastFailureAt: 800,
});
check(full.includes('concert_ingest_batches{status="PENDING"} 3') && full.includes('concert_ingest_batches{status="DONE"} 40'), 'counts per status');
check(full.includes('concert_ingest_batches{status="PROCESSING"} 0'), 'a status without batches stays 0');
check(full.includes('concert_ingest_oldest_pending_age_seconds 60\n'), 'pending age = now - min(createdAt)');
check(full.includes('concert_ingest_oldest_processing_age_seconds 10\n'), 'processing age = now - min(startedAt)');
check(full.includes('concert_ingest_last_done_timestamp_seconds 900\n'), 'last done timestamp');
check(full.includes('concert_ingest_last_failure_timestamp_seconds 800\n'), 'last failure timestamp');

const skew = renderIngestMetrics({ ...base, oldestPendingCreatedAt: 2000 });
check(skew.includes('concert_ingest_oldest_pending_age_seconds 0\n'), 'clock skew never gives a negative age');

{
  const run = (r: Partial<JobRun>) => ({ startedAt: 100, finishedAt: 160, outcome: 'DONE', scope: null, ...r }) as JobRun;
  const none: JobStatus = { job: 'flights', limited: false, last: null, lastGood: null, running: null, waiting: null };
  const text = renderJobMetrics([
    { ...none, job: 'metadata', last: run({ startedAt: 500, finishedAt: 700, outcome: 'PARTIAL' }), lastGood: run({}), waiting: 7 },
    { ...none, job: 'metadata', limited: true, last: run({ outcome: 'FAILED' }), running: { ...run({ startedAt: 970, finishedAt: null, outcome: 'RUNNING' }), here: true, progress: null } },
    { ...none, job: 'coords', last: run({ outcome: 'INTERRUPTED', finishedAt: 900 }), waiting: 0 },
    none,
  ], 1000);
  const samples = text.split('\n').filter((l) => l && !l.startsWith('#'));
  const want = [
    'concert_job_last_success_timestamp_seconds{job="metadata"} 160',
    ...['DONE', 'PARTIAL', 'FAILED', 'INTERRUPTED'].map((o) => `concert_job_last_outcome{job="metadata",outcome="${o}"} ${o === 'PARTIAL' ? 1 : 0}`),
    ...['DONE', 'PARTIAL', 'FAILED', 'INTERRUPTED'].map((o) => `concert_job_last_outcome{job="coords",outcome="${o}"} ${o === 'INTERRUPTED' ? 1 : 0}`),
    'concert_job_last_duration_seconds{job="metadata"} 200',
    'concert_job_running_age_seconds{job="metadata"} 30', 'concert_job_running_age_seconds{job="coords"} 0', 'concert_job_running_age_seconds{job="flights"} 0',
    'concert_job_waiting{job="metadata"} 7', 'concert_job_waiting{job="coords"} 0',
  ];
  check(JSON.stringify(samples) === JSON.stringify(want), `the jobs: nothing is said of what never happened, a limited run counts as running only (${JSON.stringify(samples)})`);
  check(text.endsWith('\n') && text.includes('# TYPE concert_job_waiting gauge'), 'the jobs: HELP and TYPE lines, a newline at the end');
}

{
  const text = renderSearchMetrics({ mode: 'keep', spent: 3.25, most: 20, answered: 40, failed: 2, concerts: { confirmed: 90, 'held back': 4 }, known: 30, knownNamed: 27, knownSeen: 25 });
  const samples = text.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.replace('concert_search_', ''));
  const want = [
    'mode{mode="off"} 0', 'mode{mode="keep"} 1', 'mode{mode="store"} 0', 'month_spent_dollars 3.25', 'month_limit_dollars 20', 'questions_7d{outcome="answered"} 40', 'questions_7d{outcome="failed"} 2',
    'concerts_7d{verdict="confirmed"} 90', 'concerts_7d{verdict="not there"} 0', 'concerts_7d{verdict="unopened"} 0', 'concerts_7d{verdict="held back"} 4', 'concerts_7d{verdict="not checked"} 0',
    'crawl_concerts_7d{how="known"} 30', 'crawl_concerts_7d{how="named"} 27', 'crawl_concerts_7d{how="seen"} 25',
  ];
  check(JSON.stringify(samples) === JSON.stringify(want), `the search: its money, its answers, and a verdict nobody got is 0 (${JSON.stringify(samples)})`);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
