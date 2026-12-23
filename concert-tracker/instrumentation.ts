/**
 * Next.js instrumentation — runs once when the server process starts.
 *
 * Boots the ingest queue worker so that, after a backend restart, any batches
 * that were left PENDING (or orphaned mid-PROCESSING by the crash) are recovered
 * and drained without waiting for the next POST. See app/api/ingest/worker.ts.
 * Then the flights job, and the look for background runs that ended with their process (lib/jobRuns.ts).
 * Node runtime only.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startWorker } = await import('@/app/api/ingest/worker');
    startWorker();
    const { scheduleFlights } = await import('@/lib/flights/job');
    scheduleFlights();
    const { scheduleSpotify } = await import('@/lib/spotify/job');
    scheduleSpotify();
    const { startSweeping } = await import('@/lib/jobRuns');
    startSweeping();
  }
}
