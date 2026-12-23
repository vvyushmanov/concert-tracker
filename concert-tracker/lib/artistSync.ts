/**
 * Refresh a user's followed artists from their Last.fm top artists, through
 * scripts/sync_user_artists.py. One at a time per user (#65): two would ask Last.fm
 * for the same library and write the same rows. Server only.
 */
import { EXIT_NOT_CONFIGURED, EXIT_PARTIAL, jobTag } from '@/lib/jobLog';
import { enrichUserMetadata } from '@/lib/metadataJobs';
import { runScript } from '@/lib/runScript';
import { recountPlays } from '@/lib/spotify/count';

/** What to answer the user with: an HTTP status, and its body. */
export type SyncAnswer =
  | { status: 200; body: { synced: number; created: number; updated: number } }
  | { status: 400 | 409 | 500 | 503 | 504; body: { error: string } };

/** Users whose sync is running. In memory: this process starts every sync. */
const syncing = new Set<number>();

export async function syncArtists(userId: number): Promise<SyncAnswer> {
  if (syncing.has(userId)) {
    return {
      status: 409,
      body: { error: 'Your artists are being synced already. Reload the page in a minute or two to see them.' },
    };
  }
  syncing.add(userId);
  try {
    return await sync(userId);
  } finally {
    syncing.delete(userId);
  }
}

async function sync(userId: number): Promise<SyncAnswer> {
  const tag = jobTag('artist-sync', `u${userId}`);
  const run = await runScript('sync_user_artists.py', ['--user-id', String(userId), '--no-color-log'], {
    tag, answers: ['SYNC_RESULT ', 'SYNC_ERROR '],
  });
  // However it ended, it may have written some of Last.fm's new numbers, and those may hold what
  // Spotify had added to the old ones.
  await recountPlays(userId).catch((e) => console.error(`${tag} Spotify's plays not counted:`, e));

  // Not configured, or Last.fm refused the request (unknown user, refused API
  // key, a Pro-only method: #77). Nothing was changed.
  if (run.code === EXIT_NOT_CONFIGURED) {
    const refused = run.answer.match(/SYNC_ERROR (\{.*\})/);
    let detail: string | undefined;
    try {
      detail = refused ? JSON.parse(refused[1]).detail : undefined;
    } catch {
      detail = undefined;
    }
    return {
      status: 400,
      body: {
        error: detail
          ? `Last.fm refused the request (${detail}); your artists were not changed. Check your Last.fm username in Settings, or follow artists manually.`
          : 'Last.fm is not configured for your account. Add a Last.fm username in Settings, or follow artists manually.',
      },
    };
  }
  // Last.fm failed (down, rate limit, broken reply): nothing was changed.
  if (run.code === EXIT_PARTIAL) {
    return { status: 503, body: { error: 'Last.fm did not respond; your artists were not changed. Try again later.' } };
  }
  // It may have written some of them: the next sync goes over all of them again.
  if (run.timedOut) {
    return { status: 504, body: { error: 'The sync took too long and was stopped. Try again later.' } };
  }
  if (run.code !== 0) {
    console.error(`${tag} failed (${run.ended})`); // its own lines are above, at their level
    return { status: 500, body: { error: 'Sync failed. Check server logs.' } };
  }

  const match = run.answer.match(/SYNC_RESULT (\{.*\})/);
  const stats = match ? JSON.parse(match[1]) : { synced: 0, created: 0, updated: 0 };
  // Enrich newly-synced artists' metadata (MBID + image) in the background.
  if (stats.created > 0) {
    enrichUserMetadata(userId);
  }
  return { status: 200, body: stats };
}
