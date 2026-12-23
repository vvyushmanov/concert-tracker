import { EXIT_BUSY, jobTag } from '@/lib/jobLog';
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
async function run(args: string[], scope: string, deadlineS?: number) {
  return runJob('fetch_metadata.py', [...args, '--no-color-log'], {
    job: 'metadata', scope, startedBy: 'user', tag: jobTag('metadata', scope), deadlineS,
  });
}

/** One artist takes seconds. While it runs, no other metadata run can: a hung one must not hold them up for hours. */
const ONE_ARTIST_S = 10 * 60;

/** Enrich a single newly-added artist (MBID + image). */
export function enrichArtistMetadata(artistId: number) {
  void run(['--artist-id', String(artistId)], `artist-${artistId}`, ONE_ARTIST_S);
}

/** While another run is at work this one does nothing: tried again after this, so many times. */
const AGAIN = { afterMs: 10 * 60_000, times: 12 };
/** Users whose run waits for its turn: it will see whatever is added until then. On globalThis: the start-up hook and the routes are separate bundles. */
const waiting = ((globalThis as { __metadataWaiting?: Set<number> }).__metadataWaiting ??= new Set());

/** Enrich all of a user's followed artists (used after a sync or an import adds many). */
export function enrichUserMetadata(userId: number) {
  if (waiting.has(userId)) return;
  const attempt = async (left: number): Promise<void> => {
    waiting.delete(userId);
    const { code } = await run(['--user-id', String(userId)], `u${userId}`);
    if (code !== EXIT_BUSY || left === 0 || waiting.has(userId)) return;
    waiting.add(userId);
    setTimeout(() => void attempt(left - 1), AGAIN.afterMs).unref();
  };
  void attempt(AGAIN.times);
}

/** Read a user's numbers from Last.fm again. Done when they are shown right; never rejects. */
export async function refreshPlaycounts(userId: number): Promise<void> {
  const tag = jobTag('metadata-user', `u${userId}`);
  await runJob('fetch_metadata.py', ['--user-id', String(userId), '--refresh-playcounts'], { job: 'metadata', scope: `u${userId}-playcounts`, startedBy: 'user', tag });
  // However it ended: Last.fm's new numbers may hold what Spotify had added to the old ones.
  await recountPlays(userId).catch((e) => console.error(`${tag} Spotify's plays not counted:`, e));
}
