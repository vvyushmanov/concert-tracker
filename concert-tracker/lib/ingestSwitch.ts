/**
 * INGEST_WORKER_ENABLED=false turns the ingest worker off: batches are still
 * accepted and stored, but nothing processes them and no script (metadata,
 * geocoding) is spawned. For staging, which gets a copy of production's queue
 * and must neither process it nor spend production's API quotas.
 * Anything else, or unset, means on.
 */
export function workerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.INGEST_WORKER_ENABLED?.trim().toLowerCase() !== 'false';
}
