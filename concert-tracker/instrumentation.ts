import type { Instrumentation } from 'next';

/**
 * Next.js instrumentation — runs once when the server process starts.
 *
 * Counts what the server answers and what it asks of others from then on (lib/inbound.ts, lib/outbound.ts).
 * Starts the look for work once a minute: the ingest queue, also what a restart has left in it
 * (app/api/ingest/worker.ts), and the jobs that are due (lib/jobSchedule.ts). Then the flights and
 * Spotify jobs, and the look for background runs that ended with their process (lib/jobRuns.ts).
 * Node runtime only.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { watchResponses } = await import('@/lib/inbound');
    watchResponses();
    const { watchRequests } = await import('@/lib/outbound');
    watchRequests(); // before the jobs: they ask others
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

/** An error that a page, an API route or an action didn't catch. */
export const onRequestError: Instrumentation.onRequestError = async (...error) => {
  if (process.env.NEXT_RUNTIME === 'nodejs') await (await import('@/lib/inbound')).countError(...error);
};
