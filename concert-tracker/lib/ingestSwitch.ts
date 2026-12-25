/**
 * INGEST_WORKER_ENABLED=false turns the ingest worker off: batches are still
 * accepted and stored, but nothing processes them, and none of the jobs that
 * look after the catalogue runs. For staging, which gets a copy of production's queue
 * and must neither process it nor spend production's API quotas.
 * Anything else, or unset, means on.
 */
export function workerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.INGEST_WORKER_ENABLED?.trim().toLowerCase() !== 'false';
}

const MOST_DAYS = 14; // about 350 pages of 40 KB a day

/**
 * INGEST_KEEP_PAYLOAD_DAYS=3 keeps the pages of the last three days as the agent sent them, to run
 * another writer on them and compare (#71). Without it, or with anything that is no number, a page
 * is deleted as soon as its concerts are stored. In seconds.
 */
export function keepPagesFor(env: Record<string, string | undefined> = process.env): number {
  const days = Number(env.INGEST_KEEP_PAYLOAD_DAYS);
  return days > 0 ? Math.min(days, MOST_DAYS) * 24 * 3600 : 0;
}
