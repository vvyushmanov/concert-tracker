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
export async function match(wanted: Wanted[], db: Prisma.TransactionClient = prisma): Promise<(Ours | 'namesake' | null)[]> {
  const select = { id: true, name: true, spotifyId: true } as const;
  const ours: Ours[] = [];
  for (let i = 0; i < wanted.length; i += 500) {
    const part = wanted.slice(i, i + 500);
    ours.push(...(await db.artist.findMany({
      where: { OR: [{ spotifyId: { in: part.map((w) => w.id).filter(Boolean) } }, { name: { in: part.map((w) => w.name) } }] }, select, orderBy: { id: 'asc' },
    })));
  }
  const byId = new Map<string, Ours>();
  for (const artist of ours) if (artist.spotifyId && !byId.has(artist.spotifyId)) byId.set(artist.spotifyId, artist);
  const byName = new Map(ours.map((artist) => [normalizeText(artist.name), artist]));
  // To the database some more names are the same: Weißkreuz is Weisskreuz.
  const names = new Set(wanted.map(({ name }) => normalizeText(name)));
  if (ours.some((a) => !names.has(normalizeText(a.name)) && !wanted.some((w) => w.id && w.id === a.spotifyId))) {
    const open = wanted.flatMap(({ name }) => (byName.has(normalizeText(name)) ? [] : [name]));
    const same = await db.$queryRaw<(Ours & { wanted: string })[]>`
      SELECT w.name AS wanted, a.id, a.name, a.spotifyId
      FROM JSON_TABLE(${JSON.stringify(open)}, '$[*]' COLUMNS (name VARCHAR(255) PATH '$')) w
      JOIN Artist a ON a.name = w.name COLLATE utf8mb4_unicode_ci`;
    for (const { wanted: name, ...artist } of same) byName.set(normalizeText(name), artist);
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
 * So many share a transaction: one for each took most of the time (#248). Not the whole list: until it
 * ends, the ingest waits with the artists that are new to both.
 */
const AT_ONCE = 100;

/**
 * Follow them. An artist we don't have is made, with the ID the user chose: MusicBrainz then finds
 * the MBID by it. One we have keeps what it has: the name alone doesn't prove who it is.
 *
 * If it throws, those before the one that didn't work are followed.
 */
export async function followFromSpotify(userId: number, wanted: Wanted[], inTransaction: Write = write): Promise<Followed> {
  const now = Math.floor(Date.now() / 1000);
  const done: Followed = { names: [], created: 0 };
  /** False: nothing is to be done any more. */
  const follow = async (part: Wanted[]): Promise<boolean> => {
    let result: Followed | null;
    try {
      result = await inTransaction((tx) => followPart(tx, userId, part, now));
    } catch (e) {
      // One of them doesn't work, or two are one name to the database only: the others don't suffer from it
      if (part.length === 1) throw e;
      const half = Math.ceil(part.length / 2);
      return (await follow(part.slice(0, half))) && follow(part.slice(half));
    }
    if (!result) return false;
    done.names.push(...result.names);
    done.created += result.created;
    return true;
  };
  for (const part of partsOf(wanted)) if (!(await follow(part))) break;
  return done;
}

/** Nobody twice in one part: who comes again, by ID or by name, has their turn when the first one is stored. */
function partsOf(wanted: Wanted[]): Wanted[][] {
  const [ids, names] = [new Set<string>(), new Set<string>()];
  const [first, again]: Wanted[][] = [[], []];
  for (const artist of wanted) {
    const name = normalizeText(artist.name);
    (ids.has(artist.id) || names.has(name) ? again : first).push(artist);
    if (artist.id) ids.add(artist.id);
    names.add(name);
  }
  const parts: Wanted[][] = [];
  for (let i = 0; i < first.length; i += AT_ONCE) parts.push(first.slice(i, i + AT_ONCE));
  return [...parts, ...again.map((artist) => [artist])];
}

/**
 * The ingest or another user may add the same artist at this moment. Then the database refuses this, and
 * all of it is done again and finds theirs: so nothing is looked up before the transaction.
 */
async function followPart(tx: Prisma.TransactionClient, userId: number, wanted: Wanted[], now: number): Promise<Followed> {
  const stamps = { createdAt: now, updatedAt: now };
  const ours = await match(wanted, tx);
  const unknown = wanted.filter((_, i) => ours[i] === null);
  const made = new Map<string, number>();
  if (unknown.length > 0) {
    await tx.artist.createMany({ data: unknown.map(({ id, name }) => ({ name, ...(id && { spotifyId: id, spotifyIdSource: 'user' }), ...stamps })) });
    for (const { id, name } of await tx.artist.findMany({ where: { name: { in: unknown.map(({ name }) => name) } }, select: { id: true, name: true } })) made.set(name, id);
  }
  const artists = new Map(wanted.flatMap(({ name }, i): [number, string][] => {
    const artist = ours[i];
    return artist === 'namesake' ? [] : artist ? [[artist.id, artist.name]] : [[made.get(name)!, name]];
  }));
  const follows = await tx.userArtist.findMany({ where: { userId, artistId: { in: [...artists.keys()] } }, select: { artistId: true } });
  for (const { artistId } of follows) artists.delete(artistId);
  await tx.userArtist.createMany({ data: [...artists.keys()].map((artistId) => ({ userId, artistId, viaSpotify: true, ...stamps })) });
  await takeBackPlays(tx, userId, [...artists.keys()]);
  await takeBackPlays(tx, userId, [...artists.keys()]);
  return { names: [...artists.values()], created: unknown.length };
}
