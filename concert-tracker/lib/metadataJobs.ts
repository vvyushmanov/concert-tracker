import { jobTag } from '@/lib/jobLog';
import { runJob } from '@/lib/jobRuns';
import { recountPlays } from '@/lib/spotify/count';

/**
 * Metadata enrichment (MBID via MusicBrainz + image via Fanart.tv) for somebody who
 * is not waiting for it: scripts/fetch_metadata.py in the background, its output in
 * the server log and its outcome in a JobRun row. Used to auto-enrich newly added
 * artists so they don't sit in the DB without an MBID/image.
 *
 * Server-only (starts a process) — import from route handlers only.
 */
function fireAndForget(args: string[], scope: string, deadlineS?: number) {
  void runJob('fetch_metadata.py', [...args, '--no-color-log'], {
    job: 'metadata', scope, startedBy: 'user', tag: jobTag('metadata', scope), deadlineS,
  });
}

/** One artist takes seconds. While it runs, no other metadata run can: a hung one must not hold them up for hours. */
const ONE_ARTIST_S = 10 * 60;

/** Enrich a single newly-added artist (MBID + image). */
export function enrichArtistMetadata(artistId: number) {
  fireAndForget(['--artist-id', String(artistId)], `artist-${artistId}`, ONE_ARTIST_S);
}

/** Enrich all of a user's followed artists (used after a Last.fm sync adds many). */
export function enrichUserMetadata(userId: number) {
  fireAndForget(['--user-id', String(userId)], `u${userId}`);
}

/** Read a user's numbers from Last.fm again. Done when they are shown right; never rejects. */
export async function refreshPlaycounts(userId: number): Promise<void> {
  const tag = jobTag('metadata-user', `u${userId}`);
  await runJob('fetch_metadata.py', ['--user-id', String(userId), '--refresh-playcounts'], { job: 'metadata', scope: `u${userId}-playcounts`, startedBy: 'user', tag });
  // However it ended: Last.fm's new numbers may hold what Spotify had added to the old ones.
  await recountPlays(userId).catch((e) => console.error(`${tag} Spotify's plays not counted:`, e));
}
