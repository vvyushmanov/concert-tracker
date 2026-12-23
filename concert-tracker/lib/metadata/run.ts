/** What the steps of one metadata run share (lib/metadata/job.ts). */
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import type { ProviderGuard } from '@/lib/providers/guard';
import type { Asker } from '@/lib/providers/lookup';
import { retryWrite } from '@/lib/retryWrite';

/** In their order. Their words: lib/jobProgress.ts. */
export const STEPS = ['mbids', 'spotify', 'spotify-alone', 'images'] as const;

export interface Run extends Asker {
  /** Whose metadata: one artist, those a user follows, or everybody. */
  artists: Prisma.ArtistWhereInput;
  /** One for all steps: covers count against the same limit and pause as the MBIDs. */
  musicbrainz: ProviderGuard;
  /** Of every provider the run has asked, or was going to: what went wrong with them is in its result. */
  guards: Set<ProviderGuard>;
  /** How far a step is. */
  progress(step: (typeof STEPS)[number], done: number, of: number, found: number): void;
  /** Answers the database didn't take. */
  unsaved: number;
}

/** A source that had nothing is asked again after this: all of them grow. */
export const RECHECK_S = 30 * 24 * 3600;
export const nowSec = () => Math.floor(Date.now() / 1000);
/** Not asked yet, or long ago. */
export const isDue = (checkedAt: number | null, now: number) => checkedAt === null || checkedAt < now - RECHECK_S;

/**
 * Store what came of a lookup, at once: a run that is stopped later loses nothing (#65). Only if the
 * artist is still as it was when the lookup began (`still`): another run, or a user, may have
 * changed it since. False: it had changed. null: the database didn't take it, and a later run asks again.
 */
export async function store(run: Run, artist: { id: number; name: string }, still: Prisma.ArtistWhereInput, data: Prisma.ArtistUpdateManyMutationInput): Promise<boolean | null> {
  run.signal?.throwIfAborted();
  try {
    return (await retryWrite(() => prisma.artist.updateMany({ where: { AND: [{ id: artist.id }, still] }, data }))).count === 1;
  } catch (e) {
    run.unsaved++;
    console.warn(`${run.tag} Could not store what was found about ${artist.name}, a later run asks again:`, e);
    return null;
  }
}
