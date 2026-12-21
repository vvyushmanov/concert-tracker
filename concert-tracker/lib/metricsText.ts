/** Prometheus text exposition (0.0.4) for the ingest queue. Pure: no database. */

export const INGEST_STATUSES = ['PENDING', 'PROCESSING', 'DONE', 'PARTIAL', 'ERROR'] as const;

export interface IngestMetricsInput {
  /** Batches per status; a missing status counts as 0. */
  counts: Partial<Record<string, number>>;
  /** min(createdAt) of PENDING batches, unix seconds. */
  oldestPendingCreatedAt: number | null;
  /** min(startedAt) of PROCESSING batches, unix seconds. */
  oldestProcessingStartedAt: number | null;
  /** max(finishedAt) of DONE batches. */
  lastDoneAt: number | null;
  /** max(finishedAt) over PARTIAL and ERROR batches. */
  lastFailureAt: number | null;
  /** Current time, unix seconds. */
  now: number;
  version: string;
}

/** Label values are fixed enums or the package version: escape anyway. */
function esc(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export function renderIngestMetrics(i: IngestMetricsInput): string {
  const out: string[] = [];
  const gauge = (name: string, help: string, samples: string[]) => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, ...samples);
  };
  const age = (since: number | null) => (since == null ? 0 : Math.max(0, i.now - since));

  gauge('concert_up', 'The web app is up and answering.', ['concert_up 1']);
  gauge('concert_build_info', 'Build information; the value is always 1.',
    [`concert_build_info{version="${esc(i.version)}"} 1`]);
  gauge('concert_ingest_batches', 'Ingest batches by status.',
    INGEST_STATUSES.map((s) => `concert_ingest_batches{status="${s}"} ${i.counts[s] ?? 0}`));
  gauge('concert_ingest_oldest_pending_age_seconds',
    'Age of the oldest PENDING batch; 0 if none.',
    [`concert_ingest_oldest_pending_age_seconds ${age(i.oldestPendingCreatedAt)}`]);
  gauge('concert_ingest_oldest_processing_age_seconds',
    'Time the oldest PROCESSING batch has been running; 0 if none.',
    [`concert_ingest_oldest_processing_age_seconds ${age(i.oldestProcessingStartedAt)}`]);
  if (i.lastDoneAt != null) {
    gauge('concert_ingest_last_done_timestamp_seconds', 'Unix time the last batch finished as DONE.',
      [`concert_ingest_last_done_timestamp_seconds ${i.lastDoneAt}`]);
  }
  if (i.lastFailureAt != null) {
    gauge('concert_ingest_last_failure_timestamp_seconds', 'Unix time the last batch finished as PARTIAL or ERROR.',
      [`concert_ingest_last_failure_timestamp_seconds ${i.lastFailureAt}`]);
  }
  return out.join('\n') + '\n';
}
