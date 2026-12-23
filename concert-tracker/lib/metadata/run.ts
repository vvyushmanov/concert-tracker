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
 * `imageCheckedAt` of an artist somebody wants to be asked about again, whatever image there is: an
 * admin, on the artist's page or for all of Spotify's photos. It stays until every source has answered.
 */
export const ASK_AGAIN = 0;

/** The ones people will see first: followed by somebody, then on an upcoming concert, then the newest. */
export async function seenFirst<A extends { id: number }>(artists: A[]): Promise<A[]> {
  if (artists.length < 2) return artists;
  const [follows, bills] = await Promise.all([
    prisma.userArtist.findMany({ distinct: ['artistId'], select: { artistId: true } }),
    prisma.artistConcert.findMany({ where: { concert: { dateEnd: { gte: nowSec() - 24 * 3600 } } }, distinct: ['artistId'], select: { artistId: true } }),
  ]);
  const [followed, upcoming] = [follows, bills].map((rows) => new Set(rows.map(({ artistId }) => artistId)));
  const rank = ({ id }: A) => (followed.has(id) ? 0 : upcoming.has(id) ? 1 : 2);
  // Of the followed ones, those on an upcoming concert come first, too
  return [...artists].sort((a, b) => rank(a) - rank(b) || Number(upcoming.has(b.id)) - Number(upcoming.has(a.id)) || b.id - a.id);
}

/**
 * Store what came of a lookup, at once: a run that is stopped later loses nothing (#65). Only if the
 * artist is still as it was when the lookup began (`still`): another run, or a user, may have
 * changed it since. False: it had changed. null: the database didn't take it, and a later run asks again.
 *
 * An `imageCheckedAt` in `data` doesn't replace ASK_AGAIN, unless this is the answer to it (`wanted`):
 * who wants another image may have said so since, or gets the artist's MBID first.
 */
export async function store(
  run: Run, artist: { id: number; name: string }, still: Prisma.ArtistWhereInput, data: Prisma.ArtistUpdateManyMutationInput, wanted = false,
): Promise<boolean | null> {
  run.signal?.throwIfAborted();
  const update = async (where: Prisma.ArtistWhereInput, what: typeof data) =>
    (await retryWrite(() => prisma.artist.updateMany({ where: { AND: [{ id: artist.id }, still, where] }, data: what }))).count === 1;
  const { imageCheckedAt, ...rest } = data;
  try {
    if (imageCheckedAt === undefined || wanted) return await update({}, data);
    if (await update({ OR: [{ imageCheckedAt: null }, { imageCheckedAt: { not: ASK_AGAIN } }] }, data)) return true;
    return Object.keys(rest).length > 0 && (await update({ imageCheckedAt: ASK_AGAIN }, rest));
  } catch (e) {
    run.unsaved++;
    console.warn(`${run.tag} Could not store what was found about ${artist.name}, a later run asks again:`, e);
    return null;
  }
}
