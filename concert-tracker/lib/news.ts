/**
 * Which concerts are news to a user (#40). The one definition: the concerts
 * page uses it, and the message after a crawl (#9, lib/newsDigest.ts).
 *
 * A concert is new when it got onto the user's list after their previous visit
 * (lib/visits.ts) and the user was already waiting for it: they followed one of
 * its artists, and its country, before the concert was added or that artist
 * joined its bill. A concert that is on the list only because the user has just
 * followed someone is no news.
 */
import { prisma } from '@/lib/prisma';
import { tourKey, type TourConcert } from '@/lib/tours';

/** The first date the user sees of a tour, or one more date of a tour they know. */
export type News = 'tour' | 'date';

/** A tour with no date for this long is over; the same name after that is another tour. */
export const TOUR_GAP_SECONDS = 120 * 86_400;

export interface NewsConcert extends TourConcert {
  countryId: number;
  createdAt: number;
  /** Vanished from the source since (lib/delisted.ts): probably off, so no news. */
  delistedAt?: number | null;
  /** Marked Interested / Going since then: on the list whoever plays (#123). */
  markedAt?: number | null;
  artists?: (NonNullable<TourConcert['artists']>[number] & {
    artistId: number;
    /** When the artist joined the bill. One who left it and came back has joined again: without a mark it was off the list. */
    createdAt: number;
    /** A search has brought it, and it is news only to who has waited since then or longer (#344). */
    tellSince?: number | null;
  })[];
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

/** On the list since the previous visit, and not only because of a fresh follow. */
function isUnseen(c: NewsConcert, ctx: NewsContext): boolean {
  const countryAt = ctx.countryAt.size > 0 ? (ctx.countryAt.get(c.countryId) ?? Infinity) : 0;
  let unseen = false;
  for (const a of c.artists ?? []) {
    const followedAt = ctx.followedAt.get(a.artistId);
    if (followedAt === undefined) continue;
    // The mark had already put it on the list when this artist joined.
    if (c.markedAt != null && c.markedAt < a.createdAt) continue;
    const added = Math.max(c.createdAt, a.createdAt);
    const waitingSince = Math.max(followedAt, countryAt);
    // This artist had already put it on the list.
    if (Math.max(added, waitingSince) <= ctx.seenUntil) return false;
    // The first answer about an artist brings the whole tour, for whoever has just followed them no more news than what the crawl had
    if (waitingSince <= Math.min(added, a.tellSince ?? added)) unseen = true;
  }
  return unseen;
}

export function isNew(c: NewsConcert, ctx: NewsContext): boolean {
  return c.delistedAt == null && isUnseen(c, ctx);
}

/** id → kind, for the new ones among the user's concerts. */
export function classifyNews(concerts: NewsConcert[], ctx: NewsContext): Map<number, News> {
  const fresh = concerts.filter((c) => isNew(c, ctx));
  const freshIds = new Set(fresh.map((c) => c.id));
  const known = new Set(ctx.knownTours);
  // A date the source has dropped again before the user saw it doesn't make its tour known.
  for (const c of concerts) if (!freshIds.has(c.id) && !isUnseen(c, ctx)) known.add(tourKey(c));
  return new Map(fresh.map((c) => [c.id, known.has(tourKey(c)) ? 'date' : 'tour']));
}

/**
 * The news for a user among the concerts on their list (getRelevantConcerts).
 * `onlyFavorites`: as if they followed their favorites (#15) and nobody else, so a favorite
 * who joins the bill of a concert that is on the list already makes it news.
 */
export async function getNews(userId: number, concerts: NewsConcert[], seenUntil: number, onlyFavorites = false): Promise<Map<number, News>> {
  const candidates = concerts.filter((c) => c.createdAt > seenUntil || (c.artists ?? []).some((a) => a.createdAt > seenUntil));
  if (candidates.length === 0) return new Map();

  const [follows, countries, earlier] = await Promise.all([
    prisma.userArtist.findMany({ where: { userId, ...(onlyFavorites && { favorite: true }) }, select: { artistId: true, createdAt: true } }),
    prisma.userActiveCountry.findMany({ where: { userId }, select: { countryId: true, createdAt: true } }),
    // A tour whose dates so far are over is still a tour the user knows. Not one long ago:
    // many shows are named just after the artist, and that name comes back every time.
    prisma.concert.findMany({
      where: {
        // Not the candidates themselves: an old show can be on the list only since an artist joined it.
        id: { notIn: candidates.map((c) => c.id) },
        eventName: { in: Array.from(new Set(candidates.map((c) => c.eventName))) },
        createdAt: { lte: seenUntil },
        dateEnd: { gte: seenUntil - TOUR_GAP_SECONDS },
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
