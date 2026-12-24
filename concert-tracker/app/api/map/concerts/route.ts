import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { auth } from '@/auth';
import { dayWindowWhere, getRelevantConcerts } from '@/lib/concerts';
import { DAY_SECONDS, earliestToday } from '@/lib/concertDates';
import type { ConcertStatus } from '@/lib/concertStatus';
import { MAX_FRIENDS } from '@/lib/concertFilters';
import { distanceFromHome } from '@/lib/distance';
import { flightsFor } from '@/lib/flights/read';
import { isCloser } from '@/lib/flights/view';
import { idFrom } from '@/lib/requestInput';

export async function GET(request: Request) {
  try {
    const session = await auth();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const userId = parseInt(session.user.id);
    const { searchParams } = new URL(request.url);

    // Parse query parameters
    // Days in the concert encoding (lib/concertDates.ts). Default: from today, 90 days.
    const today = earliestToday();
    const startDate = parseInt(searchParams.get('startDate') || String(today));
    const endDate = parseInt(searchParams.get('endDate') || String(today + 90 * DAY_SECONDS));
    if (![startDate, endDate].every((day) => Math.abs(day) < 2 ** 31)) {
      return NextResponse.json({ error: 'startDate and endDate must be unix seconds' }, { status: 400 });
    }
    const ids = (name: string) => (searchParams.get(name) ?? '').split(',').map(idFrom).filter((id) => id !== null);
    const [askedFriendIds, artistIds, countryIds] = [ids('friendIds'), ids('artistIds'), ids('countryIds')];

    if (askedFriendIds.length > MAX_FRIENDS) {
      return NextResponse.json({ error: `Maximum ${MAX_FRIENDS} friends can be selected` }, { status: 400 });
    }
    // A link has the ids of its sender's friends: only the user's own count.
    const friendships = askedFriendIds.length
      ? await prisma.friendship.findMany({
          where: {
            status: 'ACCEPTED',
            OR: [
              { userId, friendId: { in: askedFriendIds } },
              { friendId: userId, userId: { in: askedFriendIds } },
            ],
          },
          select: { userId: true, friendId: true },
        })
      : [];
    const friendIds = friendships.map((f) => (f.userId === userId ? f.friendId : f.userId));

    // Effective country scope: explicit request, else the user's active countries.
    let effectiveCountryIds = countryIds;
    if (effectiveCountryIds.length === 0) {
      const activeCountries = await prisma.userActiveCountry.findMany({
        where: { userId },
        select: { countryId: true },
      });
      effectiveCountryIds = activeCountries.map((ac) => ac.countryId);
    }

    // Current user's username (for their own interaction entries).
    const me = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
    const myUsername = me?.username || 'me';

    // Privacy settings (friends only; the user always sees their own).
    const friendPrivacySettings = await prisma.userSetting.findMany({
      where: { userId: { in: friendIds }, key: 'MAP_PRIVACY_GLOBAL' },
    });
    const friendPrivacyMap = new Map(friendPrivacySettings.map((s) => [s.userId, s.value === 'true']));

    // 1) The user's OWN relevant concerts (read-time personalization).
    const { concerts: ownConcerts, home } = await getRelevantConcerts(userId, {
      startDate,
      endDate,
      upcomingOnly: false,
      countryIds: effectiveCountryIds.length ? effectiveCountryIds : undefined,
      artistIds: artistIds.length ? artistIds : undefined,
    });

    // 2) Concerts friends saved (interested or going) within the same window/scope,
    // with the user's own mark on them: they may not be on the user's own list.
    const friendConcerts = friendIds.length
      ? await prisma.concert.findMany({
          where: {
            ...dayWindowWhere(startDate, endDate),
            ...(effectiveCountryIds.length > 0 && { countryId: { in: effectiveCountryIds } }),
            ...(artistIds.length > 0 && { artists: { some: { artistId: { in: artistIds } } } }),
            userInteractions: { some: { userId: { in: friendIds }, status: { not: 'NONE' } } },
          },
          include: {
            artists: {
              include: { artist: { select: { id: true, name: true, imageUrl: true } } },
              orderBy: { isPrimary: 'desc' },
            },
            cityMapping: {
              select: {
                id: true,
                originalCity: true,
                latitude: true,
                longitude: true,
                cityNormalized: { select: { normalizedCity: true } },
              },
            },
            countryObj: { select: { id: true, name: true, code: true } },
            userInteractions: {
              where: { userId: { in: [...friendIds, userId] }, status: { not: 'NONE' } },
              select: { userId: true, status: true, isPrivate: true, user: { select: { username: true } } },
            },
          },
        })
      : [];

    // 3) Merge own + friend concerts, keyed by concert id.
    type Inter = { userId: number; username: string; status: ConcertStatus; isPrivate: boolean };
    const merged = new Map<number, { concert: any; own: boolean; interactions: Map<number, Inter> }>();

    for (const c of ownConcerts) {
      const entry = merged.get(c.id) || { concert: c, own: true, interactions: new Map<number, Inter>() };
      entry.interactions.set(userId, { userId, username: myUsername, status: c.status, isPrivate: c.isPrivate });
      merged.set(c.id, entry);
    }
    for (const c of friendConcerts as any[]) {
      const entry = merged.get(c.id) || { concert: c, own: false, interactions: new Map<number, Inter>() };
      for (const ui of c.userInteractions) {
        entry.interactions.set(ui.userId, {
          userId: ui.userId,
          username: ui.user.username,
          status: ui.status,
          isPrivate: ui.isPrivate,
        });
      }
      merged.set(c.id, entry);
    }

    // How far each is from this user's home, a friend's concert too.
    const kmTo = new Map(Array.from(merged.values()).map(({ concert }) => [concert.id, distanceFromHome(home.home, concert.cityMapping)]));
    const flights = await flightsFor(home.departures, Array.from(merged.values()).map(({ concert }) => ({ ...concert, distanceKm: kmTo.get(concert.id) ?? null })));

    // 4) Shape output + apply privacy filtering.
    const processedConcerts = Array.from(merged.values())
      .map(({ concert, own, interactions }) => {
        // A city nobody has found on the map yet has no place on it.
        const { latitude, longitude } = concert.cityMapping ?? {};
        const coordinates = latitude != null && longitude != null ? { lat: Number(latitude), lng: Number(longitude) } : null;

        const visibleInteractions = Array.from(interactions.values()).filter((intr) => {
          if (intr.userId === userId) return true; // self always visible
          if (friendPrivacyMap.get(intr.userId)) return false; // friend global privacy
          if (intr.isPrivate) return false; // per-concert privacy
          return true;
        });

        // Here only because of a friend's mark: without a visible one, showing the
        // concert would give a private mark away, the user's own mark or not.
        if (!own && !visibleInteractions.some((intr) => intr.userId !== userId)) return null;

        return {
          id: concert.id,
          eventName: concert.eventName,
          eventUrl: concert.eventUrl,
          dateStart: concert.dateStart,
          dateEnd: concert.dateEnd,
          venue: concert.venue,
          city: concert.cityMapping?.originalCity || 'Unknown',
          normalizedCity: concert.cityMapping?.cityNormalized?.normalizedCity || 'Unknown',
          cityMapping: concert.cityMapping
            ? {
                originalCity: concert.cityMapping.originalCity,
                cityNormalized: concert.cityMapping.cityNormalized
                  ? { normalizedCity: concert.cityMapping.cityNormalized.normalizedCity }
                  : undefined,
              }
            : undefined,
          country: concert.countryObj,
          artists: concert.artists.map((ac: any) => ({
            id: ac.id,
            artistId: ac.artistId,
            isPrimary: ac.isPrimary,
            artist: ac.artist,
          })),
          imageUrl: concert.imageUrl,
          near: isCloser(kmTo.get(concert.id) ?? null, flights.get(concert.id)?.flight, home.nearHours),
          coordinates,
          userInteractions: visibleInteractions.map((ui) => ({
            userId: ui.userId,
            username: ui.username,
            status: ui.status,
          })),
        };
      })
      .filter((concert) => concert !== null);

    return NextResponse.json({
      concerts: processedConcerts,
      meta: {
        total: processedConcerts.length,
        dateRange: { startDate, endDate },
        userCount: [userId, ...friendIds].length,
      },
    });
  } catch (error) {
    console.error('Error fetching map concerts:', error);
    return NextResponse.json({ error: 'Failed to fetch concert data' }, { status: 500 });
  }
}
