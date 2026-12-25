/**
 * Concerts for the tests of trips. Weekdays decide what fits, so each test makes concerts of its own
 * on fixed ones, far from the seed's, of artists only its user follows.
 */
import { concertDay, serverToday } from '../lib/concertDates';
import { daysText } from '../lib/trips/view';
import { createUser, prisma, test, type Account } from './fixtures';

export const DAY = 86_400;
/** The first Saturday after 240 days: nothing of the seed is near. */
export const SAT = (() => {
  let day = serverToday() + 240 * DAY;
  while (concertDay(day).getDay() !== 6) day += DAY;
  return day;
})();
/** Days after that Saturday: 0 is the Saturday, 4 the Wednesday. */
export const on = (n: number) => SAT + n * DAY;

interface Show {
  city: string;
  /** Days after SAT. */
  day: number;
  days?: number;
  /** A price, or one of each shop. */
  ticket?: string | string[];
  favorite?: boolean;
  plays?: number;
}
/** One concert each, of an artist by the key's name: `{ Alder: { … } }` → "ui-1-2-3 Alder". */
export async function shows<K extends string>(user: Account, list: Record<K, Show>) {
  const at = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: at, updatedAt: at };
  const made = {} as Record<K, { id: number; name: string }>;
  for (const [key, s] of Object.entries(list) as [K, Show][]) {
    const name = `${user.username} ${key}`;
    const { id: cityMappingId, countryId } = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: s.city } });
    const artist = await prisma.artist.create({ data: { name, mbidCheckedAt: at, spotifyCheckedAt: at, imageCheckedAt: at, ...stamps } });
    await prisma.userArtist.create({ data: { userId: user.id, artistId: artist.id, playcount: s.plays ?? 100, favorite: s.favorite ?? false, ...stamps } });
    const { id } = await prisma.concert.create({ data: {
      eventName: name, eventUrl: `https://example.org/${encodeURIComponent(name)}`, dateStart: on(s.day), dateEnd: on(s.day + (s.days ?? 1) - 1), venue: 'A Hall', cityMappingId, countryId,
      performers: JSON.stringify([name]), ticketLinks: JSON.stringify([s.ticket ?? []].flat().map((price, i) => ({ vendor: `Shop ${i}`, price, url: `https://example.org/ticket${i}` }))), ...stamps,
      artists: { create: { artistId: artist.id, isPrimary: true, createdAt: at } },
    } });
    made[key] = { id, name };
  }
  return made;
}
export const span = (out: number, back: number) => daysText({ out: on(out), back: on(back) });

/** Another user, and the two are friends. */
export async function friendOf(user: Account): Promise<Account> {
  const friend = await createUser(test.info().parallelIndex);
  await prisma.friendship.create({ data: { userId: friend.id, friendId: user.id, status: 'ACCEPTED', createdAt: 0, updatedAt: 0 } });
  return friend;
}
/** A saved trip with these concerts: 8 nights from SAT. */
export const savedWith = async (user: Account, concerts: number[], more: { name?: string; notes?: string; shown?: boolean } = {}) =>
  (await prisma.trip.create({ data: {
    userId: user.id, name: 'Spring', dayOut: on(0), dayBack: on(8), createdAt: serverToday(), updatedAt: serverToday(), ...more, concerts: { create: concerts.map((concertId) => ({ concertId, must: false })) },
  } })).id;
