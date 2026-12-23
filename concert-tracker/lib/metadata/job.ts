/**
 * What the providers know about the artists: their MBIDs, their IDs on Spotify, and their images.
 *
 * A provider that fails never turns into data: nothing is stamped, a later run asks again, and the
 * run says so. Each answer is stored at once and by itself, so a run that is stopped loses nothing,
 * and no transaction is open while a provider is asked (#130).
 *
 * Server only.
 */
import type { Prisma } from '@prisma/client';
import { positionOf } from '@/lib/jobProgress';
import type { OwnRun, RunResult } from '@/lib/jobRuns';
import { prisma } from '@/lib/prisma';
import { ProviderGuard } from '@/lib/providers/guard';
import { MUSICBRAINZ } from '@/lib/providers/musicbrainz';
import { findImages } from './images';
import { findMbids } from './mbids';
import { nowSec, STEPS, type Run } from './run';
import { findSpotifyIds } from './spotifyIds';

/** Look up what is missing for `artists`. `own`: where it says how far it is, and whose artists they are (`scope`). */
export async function fetchMetadata(artists: Prisma.ArtistWhereInput, tag: string, signal?: AbortSignal, own?: Pick<OwnRun, 'progress' | 'scope'>): Promise<RunResult> {
  if ((await prisma.artist.count({ where: artists })) === 0) return { outcome: 'DONE', summary: 'no such artists' };

  const musicbrainz = await ProviderGuard.load(MUSICBRAINZ, 'MusicBrainz', tag);
  const run: Run = {
    artists, tag, signal, musicbrainz, guards: new Set([musicbrainz]), unsaved: 0,
    progress(step, done, of, found) {
      if (!own) return;
      const before = own.progress;
      const since = before?.step === step && before.of === of ? before.since : nowSec();
      own.progress = { step, n: STEPS.indexOf(step) + 1, steps: STEPS.length, done, of, found, since };
    },
  };
  const did: string[] = [];
  let stopped = false;
  try {
    const mbids = await findMbids(run);
    did.push(`${mbids.found} MBID(s) found, ${mbids.without} artist(s) not on MusicBrainz`);
    const ids = await findSpotifyIds(run);
    if (ids.found + ids.without > 0) did.push(`${ids.found} Spotify link(s) found, ${ids.without} artist(s) without one`);
    const images = await findImages(run);
    did.push(`${images.found} image(s) found, ${images.without} without one`);
  } catch (e) {
    if (!signal?.aborted) throw e;
    stopped = true;
  }

  // One of many lookups that failed can wait for the next day's run. For an artist somebody has just
  // followed, or looks at, it can't: the run hasn't done its work.
  const guards = [...run.guards];
  const matters = (guard: ProviderGuard) => guard.down || own?.scope !== undefined;
  did.push(...guards.flatMap((guard) => (matters(guard) ? [] : guard.problem() ?? [])));
  const problems = [
    run.unsaved > 0 && `${run.unsaved} answer(s) could not be saved`,
    ...guards.map((guard) => matters(guard) && guard.problem()),
    stopped && `stopped at its deadline${own?.progress ? `, at ${positionOf(own.progress)}` : ''}`,
  ].filter(Boolean);
  return {
    outcome: run.unsaved > 0 ? 'FAILED' : problems.length > 0 ? 'PARTIAL' : 'DONE',
    summary: did.join(', ') || null,
    error: problems.join('. ') || null,
  };
}
