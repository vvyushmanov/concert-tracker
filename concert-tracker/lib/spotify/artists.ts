/**
 * Artists of the user's Spotify and ours (#179): which of ours each one is, and following them.
 *
 * The exact ID decides. Without it the name does, as it does for the performers of a concert:
 * `Artist.name` is unique, so of two artists with one name only one can be here. If ours is on
 * Spotify somebody else, the user's can't be followed. Server only.
 */
import { serverToday } from '@/lib/concertDates';
import type { Prisma } from '@prisma/client';
import { normalizeText } from '@/lib/concertList';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { takeBackPlays } from '@/lib/unfollowedPlays';

export interface Wanted {
  /** Spotify's ID; '' when only the name is known. */
  id: string;
  name: string;
}
export interface Standing {
  /** 'namesake': ours of that name is somebody else on Spotify. */
  standing: 'new' | 'following' | 'namesake';
  /** Upcoming ones in the user's countries. */
  concerts: number;
}

export interface Ours {
  id: number;
  name: string;
  spotifyId: string | null;
}

/** Which of our artists each one is. `null`: we have nobody of that name. */
export async function match(wanted: Wanted[]): Promise<(Ours | 'namesake' | null)[]> {
  const select = { id: true, name: true, spotifyId: true } as const;
  const ours: Ours[] = [];
  for (let i = 0; i < wanted.length; i += 500) {
    const part = wanted.slice(i, i + 500);
    ours.push(...(await prisma.artist.findMany({
      where: { OR: [{ spotifyId: { in: part.map((w) => w.id).filter(Boolean) } }, { name: { in: part.map((w) => w.name) } }] }, select, orderBy: { id: 'asc' },
    })));
  }
  const byId = new Map<string, Ours>();
  for (const artist of ours) if (artist.spotifyId && !byId.has(artist.spotifyId)) byId.set(artist.spotifyId, artist);
  const byName = new Map(ours.map((artist) => [normalizeText(artist.name), artist]));
  // To the database some more names are the same: Weißkreuz is Weisskreuz.
  const names = new Set(wanted.map(({ name }) => normalizeText(name)));
  if (ours.some((a) => !names.has(normalizeText(a.name)) && !wanted.some((w) => w.id && w.id === a.spotifyId))) {
    for (const { name } of wanted.filter((w) => !byName.has(normalizeText(w.name)))) {
      const artist = await prisma.artist.findUnique({ where: { name }, select });
      if (artist) byName.set(normalizeText(name), artist);
    }
  }
  return wanted.map(({ id, name }) => {
    const named = byName.get(normalizeText(name));
    // Two spellings with one ID: the one the user's list has
    if (named && named.spotifyId === id) return named;
    const known = byId.get(id);
    if (known) return known;
    return named && id && named.spotifyId ? 'namesake' : named ?? null;
  });
}

export async function standing(userId: number, wanted: Wanted[]): Promise<Standing[]> {
  const ours = await match(wanted);
  const ids = ours.flatMap((a) => (a && a !== 'namesake' ? [a.id] : []));
  const [follows, countries] = await Promise.all([
    prisma.userArtist.findMany({ where: { userId, artistId: { in: ids } }, select: { artistId: true } }),
    prisma.userActiveCountry.findMany({ where: { userId }, select: { countryId: true } }),
  ]);
  const counts = await prisma.artistConcert.groupBy({
    by: ['artistId'], _count: true,
    where: {
      artistId: { in: ids },
      concert: {
        dateEnd: { gte: serverToday() }, delistedAt: null,
        ...(countries.length > 0 && { countryId: { in: countries.map((c) => c.countryId) } }), // none chosen: they see all of them
      },
    },
  });
  const followed = new Set(follows.map((f) => f.artistId));
  const concerts = new Map(counts.map((c) => [c.artistId, c._count]));
  return ours.map((a) => (!a || a === 'namesake' ? { standing: a ?? 'new', concerts: 0 } : { standing: followed.has(a.id) ? 'following' : 'new', concerts: concerts.get(a.id) ?? 0 }));
}

/** Does one piece of work in a transaction of its own. Null: it was not done, and nothing after it is to be. */
export type Write = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T | null>;
const write: Write = (work) => retryWrite(() => prisma.$transaction(work));

export interface Followed {
  /** Those the user didn't follow before. */
  names: string[];
  /** Artists we didn't have: they need an MBID and an image. */
  created: number;
}

/**
 * Follow them. An artist we don't have is made, with the ID the user chose: MusicBrainz then finds
 * the MBID by it. One we have keeps what it has: the name alone doesn't prove who it is.
 */
export async function followFromSpotify(userId: number, wanted: Wanted[], inTransaction: Write = write): Promise<Followed> {
  const now = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: now, updatedAt: now };
  const ours = await match(wanted);
  const done: Followed = { names: [], created: 0 };
  for (const [i, { id, name }] of wanted.entries()) {
    const artist = ours[i];
    if (artist === 'namesake') continue;
    // The ingest may add the same artist at this moment: then this is done again and finds theirs.
    const result = await inTransaction(async (tx) => {
      const known = artist ?? (await tx.artist.findUnique({ where: { name }, select: { id: true } }));
      const artistId = known?.id ?? (await tx.artist.create({ data: { name, ...(id && { spotifyId: id, spotifyIdSource: 'user' }), ...stamps } })).id;
      const { count } = await tx.userArtist.createMany({ data: [{ userId, artistId, viaSpotify: true, ...stamps }], skipDuplicates: true });
      if (count > 0) await takeBackPlays(tx, userId, [artistId]);
      return { fresh: count > 0, made: !known };
    });
    if (!result) break;
    if (result.fresh) done.names.push(artist?.name ?? name);
    if (result.made) done.created++;
  }
  return done;
}
