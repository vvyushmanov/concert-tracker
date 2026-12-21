/** Prometheus text for the ingest queue (lib/metricsText.ts). No database. */
import { renderIngestMetrics } from '../lib/metricsText';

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

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
