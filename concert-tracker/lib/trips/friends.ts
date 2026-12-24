/**
 * What friends see of a trip (#221): the days, the cities and the concerts, and who of their own friends is in.
 * Nothing else of it is read here, so nothing else can get out: not its name (it may say what isn't shown), the
 * notes, what it costs, where they live, their passport. Nor a concert they keep private, and nothing at all of
 * somebody who shows friends nothing. Server only.
 */
import type { ConcertStatus } from '@prisma/client';
import { lastDay, serverToday } from '@/lib/concertDates';
import { artistsLabel, eventLine, rowArtists } from '@/lib/concertRow';
import { friendsOf, hiding } from '@/lib/friends';
import { trimNotifications } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import type { TripDays } from './rules';
import { insertTrip, rowsOf } from './saved';
import { telegramAt, tell } from './tell';
import { tripName } from './view';

export interface FriendConcert {
  id: number;
  who: string;
  what: string | null;
  day: number;
  last: number;
  venue: string;
  /** No longer at the source. */
  delisted: boolean;
  /** Without a place while nobody has looked up where it is. */
  city: { key: number; name: string; lat: number | null; lon: number | null };
  /** What the one who looks says about it. */
  status: ConcertStatus;
}

export interface FriendTrip extends TripDays {
  id: number;
  friendId: number;
  friend: string;
  /** Made of its cities. */
  title: string;
  concerts: FriendConcert[];
  /** Others who are in, by name: friends of the one who looks. */
  others: string[];
  /** The trip of the one who looks, when they are in. */
  mine: number | null;
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** Everybody's trips of these groups. The one it began with counts as in only while friends see that trip; who joined said so. */
async function groupsOf(groupIds: (number | null)[]) {
  const known = groupIds.filter((id) => id !== null);
  if (known.length === 0) return [];
  const rows = await prisma.trip.findMany({ where: { groupId: { in: known }, deletedAt: null }, select: { id: true, userId: true, groupId: true, shown: true }, orderBy: { id: 'asc' } });
  return rows.map((t) => ({ ...t, open: t.shown || t.id !== t.groupId }));
}

/** The trips their friends show them, the next one first, without those that are over. `id`: only this one. */
export async function friendTrips(userId: number, { id, now = nowSec() }: { id?: number; now?: number } = {}): Promise<FriendTrip[]> {
  const friends = new Map((await friendsOf(userId)).filter((f) => !f.hides).map((f) => [f.id, f.username]));
  if (friends.size === 0) return [];
  const people = Array.from(friends.keys());
  const trips = await prisma.trip.findMany({
    where: { id, userId: { in: people }, shown: true, deletedAt: null, dayBack: { gte: serverToday(now) } },
    orderBy: [{ dayOut: 'asc' }, { id: 'asc' }],
    select: {
      id: true, userId: true, dayOut: true, dayBack: true, groupId: true,
      concerts: { select: { concert: { select: {
        id: true, eventName: true, dateStart: true, dateEnd: true, venue: true, performers: true, delistedAt: true,
        artists: { select: { isPrimary: true, artist: { select: { id: true, name: true, userStats: { where: { userId }, select: { playcount: true, favorite: true } } } } }, orderBy: { isPrimary: 'desc' } },
        cityMapping: { select: { originalCity: true, cityNormalizedId: true, latitude: true, longitude: true } },
        userInteractions: { where: { userId: { in: [userId, ...people] } }, select: { userId: true, status: true, isPrivate: true } },
      } } } },
    },
  });
  const groups = await groupsOf(trips.map((t) => t.groupId));

  return trips.flatMap((t): FriendTrip | [] => {
    const days = { out: t.dayOut, back: t.dayBack };
    // Those the trip can hold, as on its own page (openPlan() in address.ts); then the private ones go
    let until = -Infinity;
    const held = t.concerts.map(({ concert }) => concert).sort((a, b) => a.dateStart - b.dateStart || a.id - b.id).filter((c) => {
      const fits = c.dateStart >= days.out && lastDay(c) <= days.back && c.dateStart > until;
      if (fits) until = lastDay(c);
      return fits;
    });
    const concerts = held.filter((c) => !c.userInteractions.some((i) => i.userId === t.userId && i.isPrivate)).map((c): FriendConcert => {
      // As the one who looks knows them: their own artists first
      const row = { ...c, artists: c.artists.map(({ isPrimary, artist: { userStats: [own], ...a } }) => ({ isPrimary, artist: { ...a, followed: own !== undefined, ...own } })) };
      const artists = rowArtists(row);
      const { cityMapping: city } = c;
      return {
        id: c.id, who: artistsLabel(artists) || c.eventName, what: eventLine(row, artists), day: c.dateStart, last: lastDay(c), venue: c.venue, delisted: c.delistedAt !== null,
        city: { key: city.cityNormalizedId, name: city.originalCity, lat: city.latitude, lon: city.longitude },
        status: c.userInteractions.find((i) => i.userId === userId)?.status ?? 'NONE',
      };
    });
    if (concerts.length === 0) return []; // nothing to see, and nothing to join
    const group = groups.filter((g) => t.groupId !== null && g.groupId === t.groupId);
    return {
      id: t.id, friendId: t.userId, friend: friends.get(t.userId)!, title: tripName({ out: days.out, picks: concerts }), ...days, concerts,
      others: namesOf(group.filter((g) => g.open && g.userId !== t.userId), friends),
      mine: group.find((g) => g.userId === userId)?.id ?? null,
    };
  });
}

const namesOf = (group: { userId: number }[], friends: Map<number, string>): string[] =>
  Array.from(new Set(group.flatMap((g) => friends.get(g.userId) ?? []))).sort((a, b) => a.localeCompare(b));

/** What the owner sees of all this on their trip's page. */
export interface Sharing {
  shown: boolean;
  /** They show friends nothing (Settings, Privacy), so not this trip either. */
  hidesAll: boolean;
  /** Its concerts that friends don't see. */
  keptPrivate: number[];
  friends: number;
  /** Friends who are in. `trip`: theirs, when they show it. */
  company: { name: string; trip: number | null }[];
}

/** null: no trip of theirs. */
export async function getSharing(userId: number, id: number): Promise<Sharing | null> {
  const trip = await prisma.trip.findFirst({ where: { id, userId, deletedAt: null }, select: { shown: true, groupId: true, concerts: { select: { concertId: true } } } });
  if (!trip) return null;
  const [friends, hidden, kept, group, theirs] = await Promise.all([
    friendsOf(userId),
    hiding([userId]),
    prisma.userConcert.findMany({ where: { userId, isPrivate: true, concertId: { in: trip.concerts.map((c) => c.concertId) } }, select: { concertId: true } }),
    groupsOf([trip.groupId]),
    trip.groupId === null ? [] : friendTrips(userId),
  ]);
  const names = new Map(friends.filter((f) => !f.hides).map((f) => [f.id, f.username]));
  const inIt = group.filter((g) => g.open && g.userId !== userId);
  return {
    shown: trip.shown, hidesAll: hidden.has(userId), keptPrivate: kept.map((c) => c.concertId), friends: friends.length,
    company: namesOf(inIt, names).map((name) => ({ name, trip: theirs.find((t) => t.friend === name && inIt.some((g) => g.id === t.id))?.id ?? null })),
  };
}

/** Friends see it, or no longer do: who joined keeps their own. false: no trip of theirs. */
export const showTrip = async (userId: number, id: number, shown: boolean): Promise<boolean> =>
  (await retryWrite(() => prisma.trip.updateMany({ where: { id, userId, deletedAt: null }, data: { shown } }))).count > 0;

/**
 * A friend's trip becomes one of theirs too, with what they see of it, and the friend hears of it, once → its id,
 * and how many of its concerts are Interested now. Who is in already gets the trip they have. null: they aren't
 * shown such a trip.
 */
export async function joinTrip(userId: number, id: number, now = nowSec()): Promise<{ id: number; marked: number } | null> {
  const [trip] = await friendTrips(userId, { id, now });
  if (!trip) return null;
  if (trip.mine !== null) return { id: trip.mine, marked: 0 };
  const { friendId } = trip;
  const [{ username }, hidden, telegram] = await Promise.all([prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true } }), hiding([userId]), telegramAt(friendId, now)]);
  const joined = await retryWrite(async () => {
    const rows = await rowsOf({ must: [], picks: trip.concerts.map((c) => c.id) });
    if (rows.length === 0) return null;
    return prisma.$transaction(async (tx) => {
      // Pressed twice, the second waits here, and finds what the first one made
      const [original] = await tx.$queryRaw<{ name: string; groupId: number | null }[]>`SELECT name, groupId FROM Trip WHERE id = ${id} AND deletedAt IS NULL AND shown FOR UPDATE`;
      if (!original) return null;
      const groupId = original.groupId ?? id;
      const mine = await tx.trip.findFirst({ where: { userId, groupId, deletedAt: null }, select: { id: true } });
      if (mine) return { id: mine.id, marked: 0 };
      if (original.groupId === null) await tx.trip.update({ where: { id }, data: { groupId } });
      const made = await insertTrip(tx, { userId, name: trip.title, days: { out: trip.out, back: trip.back }, groupId }, rows, now);
      // Who shows friends nothing isn't named to them here either
      const told = hidden.has(userId) || (await tx.tripTold.createMany({ data: [{ tripId: id, what: `joined:${userId}`, at: now }], skipDuplicates: true })).count === 0;
      if (!told) await tell(tx, friendId, id, `${username} joined your trip “${original.name}”`, now, telegram, userId);
      return made;
    });
  });
  if (joined) await trimNotifications(friendId);
  return joined;
}
