/**
 * Which concerts are news to a user (#40). The one definition: the concerts
 * page uses it, and the Telegram digest (#9) will.
 *
 * A concert is new when it was added after the user's previous visit
 * (lib/visits.ts) and the user was already waiting for it: they followed one of
 * its artists, and its country, before it was added. A concert that is on the
 * list only because the user has just followed someone is no news.
 */
import { prisma } from '@/lib/prisma';
import { tourKey, type TourConcert } from '@/lib/tours';

/** The first date the user sees of a tour, or one more date of a tour they know. */
export type News = 'tour' | 'date';

export interface NewsConcert extends TourConcert {
  countryId: number;
  createdAt: number;
  /** Vanished from the source since (lib/delisted.ts): probably off, so no news. */
  delistedAt?: number | null;
  artists?: (NonNullable<TourConcert['artists']>[number] & { artistId: number })[];
}

export interface NewsContext {
  seenUntil: number;
  /** Followed artist → when the user followed them. */
  followedAt: Map<number, number>;
  /** The user's countries → when they were turned on; empty: no country filter. */
  countryAt: Map<number, number>;
  /** Tours known from dates that are not in the list (past ones). */
  knownTours?: Set<string>;
}

/** Added since the previous visit, and not only on the list because of a fresh follow. */
export function isNew(c: NewsConcert, ctx: NewsContext): boolean {
  if (c.createdAt <= ctx.seenUntil || c.delistedAt != null) return false;
  if (ctx.countryAt.size > 0 && !((ctx.countryAt.get(c.countryId) ?? Infinity) <= c.createdAt)) return false;
  return (c.artists ?? []).some((a) => (ctx.followedAt.get(a.artistId) ?? Infinity) <= c.createdAt);
}

/** id → kind, for the new ones among the user's concerts. */
export function classifyNews(concerts: NewsConcert[], ctx: NewsContext): Map<number, News> {
  const fresh = concerts.filter((c) => isNew(c, ctx));
  const freshIds = new Set(fresh.map((c) => c.id));
  const known = new Set(ctx.knownTours);
  for (const c of concerts) if (!freshIds.has(c.id)) known.add(tourKey(c));
  return new Map(fresh.map((c) => [c.id, known.has(tourKey(c)) ? 'date' : 'tour']));
}

/** The news for a user among the concerts on their list (getRelevantConcerts). */
export async function getNews(userId: number, concerts: NewsConcert[], seenUntil: number): Promise<Map<number, News>> {
  const candidates = concerts.filter((c) => c.createdAt > seenUntil);
  if (candidates.length === 0) return new Map();

  const [follows, countries, earlier] = await Promise.all([
    prisma.userArtist.findMany({ where: { userId }, select: { artistId: true, createdAt: true } }),
    prisma.userActiveCountry.findMany({ where: { userId }, select: { countryId: true, createdAt: true } }),
    // A tour whose dates so far are over is still a tour the user knows.
    prisma.concert.findMany({
      where: {
        eventName: { in: Array.from(new Set(candidates.map((c) => c.eventName))) },
        createdAt: { lte: seenUntil },
        artists: { some: { artist: { userStats: { some: { userId } } } } },
      },
      select: {
        id: true, countryId: true, eventName: true, dateStart: true, dateEnd: true, performers: true,
        artists: { select: { artistId: true, isPrimary: true, artist: { select: { id: true, name: true } } } },
      },
    }),
  ]);
  return classifyNews(concerts, {
    seenUntil,
    followedAt: new Map(follows.map((f) => [f.artistId, f.createdAt])),
    countryAt: new Map(countries.map((c) => [c.countryId, c.createdAt])),
    // Only dates in the user's countries: the others were never on the list.
    knownTours: new Set(
      earlier.filter((c) => countries.length === 0 || countries.some((a) => a.countryId === c.countryId)).map(tourKey)
    ),
  });
}
