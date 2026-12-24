import type { Concert } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { earliestToday, utcDayStart } from '@/lib/concertDates';
import type { ConcertStatus } from '@/lib/concertStatus';
import { distanceFromHome, isNear, type HomeInfo } from '@/lib/distance';
import { getHome } from '@/lib/homeCity';
import { withPlays } from '@/lib/plays';

/**
 * Read-time personalization core (Milestone 1).
 *
 * Concerts are stored GLOBALLY (the scraper/agent no longer materializes per-user
 * rows). "Relevant to a user" is computed here at read time:
 *   - the concert is in one of the user's active countries (UserActiveCountry), and
 *   - at least one linked artist is in the user's followed set (UserArtist), or the
 *     user marked it Interested / Going (UserConcert). The mark is the user's own word:
 *     the concert stays when the act they follow drops out, or when they unfollow it
 *     (#123). `onlyMarked()` in lib/concertStatus.ts tells those apart.
 * The page of one artist asks for that artist's concerts instead (`withArtist`, #284).
 *
 * The rest of UserConcert (notes / isPrivate) is user-state and is left-joined in.
 *
 * Every read surface (home, calendar, countries, artists, map) goes through this
 * helper so the personalization rules live in exactly one place.
 */

export interface RelevantConcertsOptions {
  /** Filter to a single country by full name (e.g. "France"). */
  countryName?: string | null;
  /** Filter to a single original city string. */
  city?: string | null;
  /**
   * Explicit country id allow-list (e.g. the map's `countryIds` param).
   * When omitted/empty, the user's active countries are used. When the user has
   * no active countries either, no country restriction is applied.
   */
  countryIds?: number[];
  /**
   * Restrict to a subset of artists (e.g. the map's artist filter). Intersected
   * with the user's followed set — only followed artists are ever relevant. A marked
   * concert without one of them is not in the answer: the user asked for these artists.
   */
  artistIds?: number[];
  /**
   * The page of one artist: every concert with this artist on the bill, whomever the user follows
   * (#284). For a followed artist these are the ones of the user's own list.
   */
  withArtist?: number;
  /**
   * Only concerts whose last day is today or later. Default true. Ignored if a
   * date window or `endedBefore` is given. "Today" is the earliest today any
   * viewer can have (see lib/concertDates.ts); the browser trims the rest.
   */
  upcomingOnly?: boolean;
  /**
   * The first day that counts as upcoming. Default earliestToday(): a buffer of
   * one day for lists the browser trims to the viewer's day. Counts computed
   * on the server pass serverToday() instead.
   */
  upcomingFrom?: number;
  /** Past concerts: the last day is before this day (unix seconds, midnight UTC). Newest first. */
  endedBefore?: number;
  /** Paging, for the past-concerts list. */
  take?: number;
  skip?: number;
  /**
   * Explicit window of days (used by the map). Overrides `upcomingOnly`. A
   * concert is in it when it overlaps: its last day is on or after the day of
   * `startDate` and it starts by `endDate`.
   */
  startDate?: number;
  endDate?: number;
  /** These too, whatever their artists, country and days: a trip can be about a friend's concert (#216). */
  alsoIds?: number[];
}

/**
 * Prisma `where` for concerts that overlap a window of days. `startDate` is
 * floored to its day (older clients send "now"); the last day of a concert is
 * the later of dateStart and dateEnd.
 */
export function dayWindowWhere(startDate?: number, endDate?: number): Record<string, unknown> {
  const where: Record<string, unknown> = {};
  if (startDate !== undefined) {
    const day = utcDayStart(startDate);
    where.OR = [{ dateEnd: { gte: day } }, { dateStart: { gte: day } }];
  }
  if (endDate !== undefined) where.dateStart = { lte: endDate };
  return where;
}

export interface RelevantArtist {
  id: number;
  name: string;
  imageUrl: string | null;
  /** Per-user listening stats merged from UserArtist (0 when not present). */
  playcount: number;
  playcount12month: number;
  recent: boolean;
  /** True when this artist is in the user's followed set. */
  followed: boolean;
  /** One of the user's favorites (#15). */
  favorite: boolean;
}

export interface RelevantConcert {
  id: number;
  eventName: string;
  eventUrl: string;
  dateStart: number;
  dateEnd: number;
  venue: string;
  cityMappingId: number;
  countryId: number;
  postalCode: string | null;
  performers: string;
  imageUrl: string | null;
  organizer: string | null;
  organizerUrl: string | null;
  ticketLinks: string;
  delistedAt: number | null;
  createdAt: number;
  updatedAt: number;
  cityMapping: any;
  countryObj: any;
  /** Pure user-state from UserConcert (defaults when no row exists). */
  status: ConcertStatus;
  /** When the user last changed their mark or notes, if it is marked. */
  markedAt: number | null;
  notes: string | null;
  isPrivate: boolean;
  /** Km from the user's home city (#38); null without a home or without city coordinates. */
  distanceKm: number | null;
  /** Within the user's "closer to home" threshold. */
  near: boolean;
  /** Primary-artist convenience fields (backward compat with existing pages). */
  artistId: number | undefined;
  artist: RelevantArtist | null;
  artists: Array<{
    id: number;
    artistId: number;
    concertId: number;
    isPrimary: boolean;
    /** When the artist joined the bill (lib/news.ts). */
    createdAt: number;
    artist: RelevantArtist;
  }>;
}

export interface RelevantConcertsResult {
  /**
   * Shaped concerts. Typed `any[]` to match the codebase's existing loosely-typed
   * concert objects (the client components consume `any`); the concrete runtime
   * shape is documented by `RelevantConcert` above.
   */
  concerts: any[];
  /** The user's followed artist ids (UserArtist), for callers that need the set. */
  followedArtistIds: number[];
  /** The user has marked one of them as a favorite (#15). */
  hasFavorites: boolean;
  /** The user's home city and threshold, as used for the distances. */
  home: HomeInfo;
}

const unique = (ids: number[]) => Array.from(new Set(ids));
const byId = <T extends { id: number }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));

/**
 * The concerts with their lineups, the headliner first, their places and countries. A read for each
 * table, put together here: with an `include` Prisma's engine does it, and for the thousands of
 * performers on a user's list that took most of the time of every page (#267).
 */
async function withRelated(concerts: Concert[]) {
  if (concerts.length === 0) return [];
  const [links, places, countries] = await Promise.all([
    prisma.artistConcert.findMany({
      where: { concertId: { in: concerts.map((c) => c.id) } },
      select: { id: true, artistId: true, concertId: true, isPrimary: true, createdAt: true },
      orderBy: [{ isPrimary: 'desc' }, { id: 'asc' }],
    }),
    prisma.cityMapping.findMany({
      where: { id: { in: unique(concerts.map((c) => c.cityMappingId)) } },
      include: { cityNormalized: { select: { normalizedCity: true } } },
    }).then(byId),
    prisma.country.findMany({ where: { id: { in: unique(concerts.map((c) => c.countryId)) } } }).then(byId),
  ]);
  const artists = byId(await prisma.artist.findMany({
    where: { id: { in: unique(links.map((link) => link.artistId)) } },
    select: { id: true, name: true, imageUrl: true },
  }));
  const lineups = new Map(concerts.map((c) => [c.id, [] as ((typeof links)[number] & { artist: { id: number; name: string; imageUrl: string | null } })[]]));
  for (const link of links) {
    const artist = artists.get(link.artistId);
    if (artist) lineups.get(link.concertId)!.push({ ...link, artist });
  }
  // Something the ingest removed between two of these reads is left out
  return concerts.flatMap((c) => {
    const [cityMapping, countryObj] = [places.get(c.cityMappingId), countries.get(c.countryId)];
    return cityMapping && countryObj ? [{ ...c, artists: lineups.get(c.id)!, cityMapping, countryObj }] : [];
  });
}

/**
 * Fetch the concerts relevant to `userId`, fully shaped with the user's
 * interaction state and per-artist playcounts.
 */
export async function getRelevantConcerts(
  userId: number,
  opts: RelevantConcertsOptions = {}
): Promise<RelevantConcertsResult> {
  const upcomingOnly = opts.upcomingOnly ?? true;

  // 1. Followed artists (UserArtist) + per-artist stats map, and the home city.
  const [userArtists, home] = await Promise.all([prisma.userArtist.findMany({ where: { userId } }), getHome(userId)]);
  const followedArtistIds = userArtists.map((ua) => ua.artistId);
  const hasFavorites = userArtists.some((ua) => ua.favorite);
  const statsMap = new Map(userArtists.map((ua) => [ua.artistId, withPlays(ua)]));

  // Optionally restrict to a requested subset (intersected with followed).
  let queryArtistIds = followedArtistIds;
  const byArtist = opts.artistIds !== undefined && opts.artistIds.length > 0;
  if (byArtist) {
    const requested = new Set(opts.artistIds);
    queryArtistIds = followedArtistIds.filter((id) => requested.has(id));
    if (queryArtistIds.length === 0) {
      return { concerts: [], followedArtistIds, hasFavorites, home };
    }
  }

  // 2. Country scope: explicit ids > user's active countries > unrestricted.
  let countryIds = opts.countryIds && opts.countryIds.length > 0 ? opts.countryIds : [];
  if (countryIds.length === 0) {
    const active = await prisma.userActiveCountry.findMany({
      where: { userId },
      select: { countryId: true },
    });
    countryIds = active.map((ac) => ac.countryId);
  }

  // 3. Build the where clause and query the GLOBAL concert table.
  const followed = { artists: { some: { artistId: { in: queryArtistIds } } } };
  const marked = { userInteractions: { some: { userId, status: { not: 'NONE' } } } };
  // Under AND: the date window below has an OR of its own.
  const ofArtist = opts.withArtist !== undefined && { artists: { some: { artistId: opts.withArtist } } };
  const where: any = { AND: [ofArtist || (byArtist ? followed : { OR: [followed, marked] })] };

  // 4. Date window. Concert dates are calendar days (lib/concertDates.ts), so
  // "upcoming" compares the last day with today, never dateStart with now.
  if (opts.startDate !== undefined || opts.endDate !== undefined) {
    Object.assign(where, dayWindowWhere(opts.startDate, opts.endDate));
  } else if (opts.endedBefore !== undefined) {
    where.dateEnd = { lt: opts.endedBefore };
    where.dateStart = { lt: opts.endedBefore };
  } else if (upcomingOnly) {
    const today = opts.upcomingFrom ?? earliestToday();
    where.OR = [{ dateEnd: { gte: today } }, { dateStart: { gte: today } }];
  }
  if (countryIds.length > 0) where.countryId = { in: countryIds };
  if (opts.countryName) where.countryObj = { name: opts.countryName };
  if (opts.city) where.cityMapping = { originalCity: opts.city };

  const found = await prisma.concert.findMany({
    where: opts.alsoIds?.length ? { OR: [{ id: { in: opts.alsoIds } }, where] } : where,
    orderBy:
      opts.endedBefore !== undefined
        ? [{ dateStart: 'desc' }, { id: 'desc' }]
        : [{ dateStart: 'asc' }, { id: 'asc' }],
    ...(opts.take !== undefined && { take: opts.take }),
    ...(opts.skip !== undefined && { skip: opts.skip }),
  });

  // 5. What belongs to them, and the user's interaction state (UserConcert).
  const [concerts, userConcerts] = await Promise.all([
    withRelated(found),
    found.length ? prisma.userConcert.findMany({ where: { userId, concertId: { in: found.map((c) => c.id) } } }) : [],
  ]);
  const ucMap = new Map(userConcerts.map((uc) => [uc.concertId, uc]));

  // 6. Shape (merge interaction state + per-artist playcounts + primary artist).
  const shaped: RelevantConcert[] = concerts.map((concert) => {
    const uc = ucMap.get(concert.id);
    const artists = concert.artists.map((ac) => {
      const stats = statsMap.get(ac.artistId);
      return {
        id: ac.id,
        artistId: ac.artistId,
        concertId: ac.concertId,
        isPrimary: ac.isPrimary,
        createdAt: ac.createdAt,
        artist: {
          ...ac.artist,
          playcount: stats?.playcount ?? 0,
          playcount12month: stats?.playcount12month ?? 0,
          recent: stats?.recent ?? false,
          followed: statsMap.has(ac.artistId),
          favorite: stats?.favorite ?? false,
        },
      };
    });
    const primary = artists.find((a) => a.isPrimary) || artists[0];
    const distanceKm = distanceFromHome(home.home, concert.cityMapping);
    return {
      ...concert,
      status: uc?.status ?? 'NONE',
      markedAt: uc && uc.status !== 'NONE' ? uc.updatedAt : null,
      notes: uc?.notes ?? null,
      isPrivate: uc?.isPrivate ?? false,
      distanceKm,
      near: isNear(distanceKm, home.nearHours),
      artistId: primary?.artistId,
      artist: primary?.artist ?? null,
      artists,
    };
  });

  return { concerts: shaped, followedArtistIds, hasFavorites, home };
}
