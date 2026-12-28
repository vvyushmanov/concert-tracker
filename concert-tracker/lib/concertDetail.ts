/** One concert as its panel, its page and its calendar file need it. Server only. */
import { isCloser } from '@/lib/closer';
import { distanceFromHome, shortPlace } from '@/lib/distance';
import { flightsFor } from '@/lib/flights/read';
import { calendarSwitch } from '@/lib/googleCalendar/account';
import { getHome } from '@/lib/homeCity';
import { withPlays } from '@/lib/plays';
import { prisma } from '@/lib/prisma';
import { goneSites, sourceLinks } from '@/lib/sourceLinks';
import { standIn } from '@/lib/standIn';
import { normalizeTicketLinks } from '@/lib/ticketLinks';
import { tripsWith } from '@/lib/trips/saved';

/**
 * Load one concert with the user's state (UserConcert) and the user's artist
 * stats, shaped for the concert panel and the concert page. GET and PATCH both
 * return this shape, so the panel can replace its copy with the PATCH result.
 */
export async function loadConcert(concertId: number, userId: number | null) {
  const concert = await prisma.concert.findUnique({
    where: { id: concertId },
    include: {
      artists: {
        include: { artist: true },
        orderBy: { isPrimary: 'desc' }, // Primary artist first
      },
      cityMapping: {
        include: { cityNormalized: { include: { country: true } } },
      },
      countryObj: true,
      sources: { orderBy: [{ leads: 'desc' }, { sourceId: 'asc' }] },
      userInteractions: userId
        ? { where: { userId }, select: { status: true, notes: true, isPrivate: true } }
        : false,
    },
  });
  if (!concert) return null;

  // "Your artist" = the user has a UserArtist row for it (follows it), whatever
  // the playcount. Mirrors getRelevantConcerts() so the chips are consistent.
  let statsMap = new Map<number, { playcount: number; favorite: boolean }>();
  if (userId) {
    const stats = await prisma.userArtist.findMany({
      where: { userId, artistId: { in: concert.artists.map((ac) => ac.artistId) } },
    });
    statsMap = new Map(stats.map((ua) => [ua.artistId, withPlays(ua)]));
  }

  const { home, nearHours, departures } = userId ? await getHome(userId) : { home: null, nearHours: 0, departures: [] };
  const distanceKm = distanceFromHome(home, concert.cityMapping);
  const flights = (await flightsFor(departures, [{ ...concert, distanceKm }])).get(concert.id);

  const artists = concert.artists.map((ac) => ({
    id: ac.id,
    artistId: ac.artistId,
    concertId: ac.concertId,
    isPrimary: ac.isPrimary,
    artist: {
      ...ac.artist,
      playcount: statsMap.get(ac.artistId)?.playcount ?? 0,
      followed: statsMap.has(ac.artistId),
      favorite: statsMap.get(ac.artistId)?.favorite ?? false,
    },
  }));

  const userInteraction = (concert as any).userInteractions?.[0];
  return {
    ...concert,
    performers: JSON.parse(concert.performers),
    ticketLinks: normalizeTicketLinks(concert.ticketLinks, concert.eventUrl),
    eventPages: sourceLinks(concert.eventUrl, concert.sources),
    goneFrom: goneSites(concert.sources),
    sources: undefined, // what each has said is the server's own
    status: userInteraction?.status ?? 'NONE',
    notes: userInteraction?.notes || null,
    isPrivate: userInteraction?.isPrivate ?? false,
    distanceKm,
    near: isCloser({ home, nearHours }, { ...concert, distanceKm }, flights?.flight),
    homeCity: home ? shortPlace(home) : null,
    flights: flights ?? null,
    googleCalendar: userId ? await calendarSwitch(userId) : null,
    trips: userId ? await tripsWith(userId, concert.id) : [],
    standIn: standIn({ ...concert, artists }),
    userInteractions: undefined, // Remove from response
    artists,
  };
}

export function parseConcertId(id: string): number | null {
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? n : null;
}
