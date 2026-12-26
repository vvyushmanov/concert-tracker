import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { dismissHint } from '@/lib/hints';
import { keepPlays, takeBackPlays } from '@/lib/unfollowedPlays';

/**
 * Followed-artist management (M1.4). The `UserArtist` table is a user's followed
 * set, which (together with active countries) drives read-time personalization.
 * These helpers back the manual follow/unfollow + search routes; an import from
 * Spotify (lib/spotify/artists.ts) is the other way rows get created.
 *
 * Extracted from the routes so the logic is unit-testable without HTTP/auth.
 */

export type FollowResult =
  | { ok: true; artist: { id: number; name: string }; created: boolean }
  | { ok: false; status: number; error: string };

/**
 * Follow an artist by id, or by name (creating the global Artist if new).
 * `created` is true when a brand-new Artist row was created (the caller should
 * then enrich its metadata — MBID/image — since it has none yet).
 * `noneOfThese`: MusicBrainz has others of that name, and the user said it is none of them (#350): a new
 * artist then never gets the MBID of one.
 *
 * The ingest, an import or another user may add the same artist at the same
 * moment: each step is done again then, and finds their row (#68).
 */
export async function followArtist(
  userId: number,
  input: { artistId?: number | string | null; name?: string | null; noneOfThese?: boolean }
): Promise<FollowResult> {
  const now = Math.floor(Date.now() / 1000);
  let artistId: number | null = input.artistId != null ? parseInt(String(input.artistId)) : null;
  let created = false;

  if (!artistId && input.name) {
    const name = String(input.name).trim();
    if (!name) return { ok: false, status: 400, error: 'Artist name cannot be empty' };
    ({ artistId, created } = await retryWrite(async () => {
      const known = await prisma.artist.findUnique({ where: { name } });
      const artist = known ?? (await prisma.artist.create({ data: { name, ...(input.noneOfThese && { mbidSource: 'none' }), createdAt: now, updatedAt: now } }));
      return { artistId: artist.id, created: !known };
    }));
  }

  if (!artistId || isNaN(artistId)) {
    return { ok: false, status: 400, error: 'artistId or name is required' };
  }

  const artist = await prisma.artist.findUnique({ where: { id: artistId } });
  if (!artist) return { ok: false, status: 404, error: 'Artist not found' };

  await retryWrite(() =>
    prisma.$transaction(async (tx) => {
      await tx.userArtist.upsert({
        where: { userId_artistId: { userId, artistId: artist.id } },
        update: { updatedAt: now, viaSpotify: false }, // their own now, wherever it came from (#179)
        create: { userId, artistId: artist.id, playcount: 0, playcount12month: 0, recent: false, createdAt: now, updatedAt: now },
      });
      await takeBackPlays(tx, userId, [artist.id]);
    })
  );

  return { ok: true, artist: { id: artist.id, name: artist.name }, created };
}

/**
 * Unfollow an artist (idempotent). Last.fm's play counts are kept for when they follow them again (#279).
 * Whom somebody unfollows isn't suggested to them for being played a lot (#243).
 */
export async function unfollowArtist(userId: number, artistId: number): Promise<void> {
  const gone = await retryWrite(() =>
    prisma.$transaction(async (tx) => {
      const follow = await tx.userArtist.findUnique({ where: { userId_artistId: { userId, artistId } } });
      if (!follow) return false;
      await keepPlays(tx, follow);
      return (await tx.userArtist.deleteMany({ where: { id: follow.id } })).count > 0;
    })
  );
  if (gone) await dismissHint(userId, artistId, true);
}

/**
 * Mark followed artists as favorites, or take the mark off (#15). Returns how many of them
 * the user follows: the mark is on the follow and goes with it, the others are left alone.
 */
export async function setFavorite(userId: number, artistIds: number[], favorite: boolean): Promise<number> {
  const updatedAt = Math.floor(Date.now() / 1000);
  const { count } = await retryWrite(() =>
    prisma.userArtist.updateMany({ where: { userId, artistId: { in: artistIds } }, data: { favorite, updatedAt } })
  );
  return count;
}

export interface ArtistSearchResult {
  id: number;
  name: string;
  imageUrl: string | null;
  following: boolean;
}

/** Search global artists by name, annotated with whether the user follows each. */
export async function searchArtists(userId: number, q: string): Promise<ArtistSearchResult[]> {
  const query = (q || '').trim();
  if (query.length < 2) return [];

  const artists = await prisma.artist.findMany({
    where: { name: { contains: query } },
    take: 20,
    orderBy: { name: 'asc' },
    select: { id: true, name: true, imageUrl: true },
  });

  const followed = new Set(
    (
      await prisma.userArtist.findMany({
        where: { userId, artistId: { in: artists.map((a) => a.id) } },
        select: { artistId: true },
      })
    ).map((x) => x.artistId)
  );

  return artists.map((a) => ({ ...a, following: followed.has(a.id) }));
}
