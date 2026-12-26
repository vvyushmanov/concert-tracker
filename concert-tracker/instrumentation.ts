/**
 * Next.js instrumentation — runs once when the server process starts.
 *
 * Counts what is asked of others from then on (lib/outbound.ts). Starts the look for work once a minute: the ingest queue, also what a restart has left in it
 * (app/api/ingest/worker.ts), and the jobs that are due (lib/jobSchedule.ts). Then the flights and
 * Spotify jobs, and the look for background runs that ended with their process (lib/jobRuns.ts).
 * Node runtime only.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { watchRequests } = await import('@/lib/outbound');
    watchRequests(); // first: whatever starts here asks others
    const { startSchedule } = await import('@/lib/jobSchedule');
    startSchedule();
    const { scheduleFlights } = await import('@/lib/flights/job');
    scheduleFlights();
    const { scheduleSpotify } = await import('@/lib/spotify/job');
    scheduleSpotify();
    const { startSweeping } = await import('@/lib/jobRuns');
    startSweeping();
  }
}
