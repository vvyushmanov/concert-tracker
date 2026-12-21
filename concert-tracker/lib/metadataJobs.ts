import { spawn } from 'child_process';
import { forwardJob, jobTag, logJobExit } from '@/lib/jobLog';

/**
 * Fire-and-forget metadata enrichment (MBID via MusicBrainz + image via Fanart.tv)
 * by spawning scripts/fetch_metadata.py in the background, its output forwarded
 * to the server log (lib/jobLog.ts). Used to auto-enrich newly added
 * artists so they don't sit in the DB without an MBID/image.
 *
 * Server-only (uses child_process) — import from route handlers only.
 */
function fireAndForget(args: string[], id: string) {
  const tag = jobTag('metadata', id);
  try {
    const proc = spawn(
      'python3',
      ['-u', '/app/scripts/fetch_metadata.py', ...args, '--no-color-log'],
      { cwd: '/app/scripts' }
    );
    forwardJob(proc, tag);
    proc.on('error', (e) => console.error(`${tag} failed to start:`, e));
    proc.on('close', (code) => logJobExit(tag, code));
  } catch (e) {
    console.error(`${tag} spawn error:`, e);
  }
}

/** Enrich a single newly-added artist (MBID + image). */
export function enrichArtistMetadata(artistId: number) {
  fireAndForget(['--artist-id', String(artistId)], `artist-${artistId}`);
}

/** Enrich all of a user's followed artists (used after a Last.fm sync adds many). */
export function enrichUserMetadata(userId: number) {
  fireAndForget(['--user-id', String(userId)], `u${userId}`);
}
