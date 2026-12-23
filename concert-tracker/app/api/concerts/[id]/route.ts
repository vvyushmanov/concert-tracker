import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { auth } from '@/auth';
import { normalizeTicketLinks } from '@/lib/ticketLinks';
import { resolveConcertId } from '@/lib/concertAlias';
import { CONCERT_STATUSES, isConcertStatus, isSaved } from '@/lib/concertStatus';
import { distanceFromHome, isNear, shortPlace } from '@/lib/distance';
import { getHome } from '@/lib/homeCity';
import { kickFlights } from '@/lib/flights/job';
import { flightsFor } from '@/lib/flights/read';
import { isSlow } from '@/lib/flights/view';
import { withPlays } from '@/lib/plays';

/**
 * Load one concert with the user's state (UserConcert) and the user's artist
 * stats, shaped for the concert panel and the concert page. GET and PATCH both
 * return this shape, so the panel can replace its copy with the PATCH result.
 */
async function loadConcert(concertId: number, userId: number | null) {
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

  const userInteraction = (concert as any).userInteractions?.[0];
  return {
    ...concert,
    performers: JSON.parse(concert.performers),
    ticketLinks: normalizeTicketLinks(concert.ticketLinks, concert.eventUrl),
    status: userInteraction?.status ?? 'NONE',
    notes: userInteraction?.notes || null,
    isPrivate: userInteraction?.isPrivate ?? false,
    distanceKm,
    near: isNear(distanceKm, nearHours) && !(flights?.flight && isSlow(flights.flight, nearHours)),
    homeCity: home ? shortPlace(home) : null,
    flights: flights ?? null,
    userInteractions: undefined, // Remove from response
    artists: concert.artists.map((ac) => ({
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
    })),
  };
}

function parseId(id: string): number | null {
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    const requestedId = parseId((await params).id);
    if (requestedId === null) {
      return NextResponse.json({ error: 'Invalid concert ID' }, { status: 400 });
    }
    const concertId = await resolveConcertId(requestedId);

    const concert = await loadConcert(concertId, session ? parseInt(session.user.id) : null);
    if (!concert) {
      return NextResponse.json({ error: 'Concert not found' }, { status: 404 });
    }
    return NextResponse.json(concert);
  } catch (error) {
    console.error('Error fetching concert:', error);
    return NextResponse.json({ error: 'Failed to fetch concert' }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const requestedId = parseId((await params).id);
    const userId = parseInt(session.user.id);
    if (requestedId === null) {
      return NextResponse.json({ error: 'Invalid concert ID' }, { status: 400 });
    }
    const concertId = await resolveConcertId(requestedId);

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
    }
    const { status, isPrivate } = body ?? {};
    let { notes } = body ?? {};

    // A tab opened before #35 still sends `interested`: fail it loudly, so its
    // star doesn't look saved.
    if (body?.interested !== undefined) {
      return NextResponse.json({ error: 'interested was replaced by status; reload the page' }, { status: 400 });
    }
    if (status !== undefined && !isConcertStatus(status)) {
      return NextResponse.json({ error: `status must be one of ${CONCERT_STATUSES.join(', ')}` }, { status: 400 });
    }
    if (notes !== undefined && notes !== null && typeof notes !== 'string') {
      return NextResponse.json({ error: 'notes must be a string or null' }, { status: 400 });
    }
    if (isPrivate !== undefined && typeof isPrivate !== 'boolean') {
      return NextResponse.json({ error: 'isPrivate must be a boolean' }, { status: 400 });
    }
    // An empty or blank note is no note: store NULL.
    if (typeof notes === 'string' && notes.trim() === '') notes = null;

    const exists = await prisma.concert.findUnique({ where: { id: concertId }, select: { id: true } });
    if (!exists) {
      return NextResponse.json({ error: 'Concert not found' }, { status: 404 });
    }

    const now = Math.floor(Date.now() / 1000);
    await retryWrite(() =>
      prisma.userConcert.upsert({
        where: { userId_concertId: { userId, concertId } },
        update: {
          ...(status !== undefined && { status, interested: isSaved(status) }),
          ...(notes !== undefined && { notes }),
          ...(isPrivate !== undefined && { isPrivate }),
          updatedAt: now,
        },
        create: {
          userId,
          concertId,
          status: status ?? 'NONE',
          interested: isSaved(status ?? 'NONE'), // for a rollback, see schema.prisma
          notes: notes ?? null,
          isPrivate: isPrivate ?? false,
          createdAt: now,
          updatedAt: now,
        },
      })
    );

    // A saved concert gets a live flight price.
    if (status !== undefined && isSaved(status)) kickFlights();

    const concert = await loadConcert(concertId, userId);
    if (!concert) {
      return NextResponse.json({ error: 'Concert not found' }, { status: 404 });
    }
    return NextResponse.json(concert);
  } catch (error) {
    console.error('Error updating concert:', error);
    return NextResponse.json({ error: 'Failed to update concert' }, { status: 500 });
  }
}
