/**
 * Concerts for the tests of trips. Weekdays decide what fits, so each test makes concerts of its own
 * on fixed ones, far from the seed's, of artists only its user follows.
 */
import type { Locator } from '@playwright/test';
import { concertDay, serverToday } from '../lib/concertDates';
import { getHome } from '../lib/homeCity';
import { retryWrite } from '../lib/retryWrite';
import { storedKey } from '../lib/trips/fareRows';
import type { Plan } from '../lib/trips/rules';
import type { Connection, Part, Times } from '../lib/trips/timetable';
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

const round = (n: number) => Number(n.toFixed(2));
/** Of a city, as the timetables are asked. */
export const place = async (city: string) => {
  const c = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: city }, orderBy: { id: 'asc' } });
  return `${round(c.latitude!)},${round(c.longitude!)}`;
};
export const conn = (leaves: string, arrives: string, minutes: number, line: string, more: Partial<Connection> = {}): Connection =>
  ({ leaves, arrives, nights: 0, minutes, door: minutes + 40, changes: 0, from: 'Wien Hbf', to: 'Praha hl.n.', lines: [line], ...more });
/** The table is everybody's, so each test has weeks of its own; the computer's and the phone's write the same. */
export async function known(fromAt: string, toAt: string, day: number, part: Part, connections: Times) {
  const row = { fromAt, toAt, day: on(day), part };
  const data = { connections: JSON.stringify(connections), askedAt: Math.floor(Date.now() / 1000) };
  await retryWrite(() => prisma.rideTimes.upsert({ where: { fromAt_toAt_day_part: row }, update: data, create: { ...row, ...data } }));
}

/** The price of its flights, some days ago, as the job stores it. */
export async function fares(user: Account, id: number, concerts: { id: number }[], prices: [ago: number, euros: number][]) {
  const rows = await prisma.concert.findMany({ where: { id: { in: concerts.map((c) => c.id) } }, include: { cityMapping: true }, orderBy: { dateStart: 'asc' } });
  const plan = { out: on(0), back: on(8), picks: rows.map((c) => ({ city: { key: c.cityMapping!.cityNormalizedId }, day: c.dateStart, last: c.dateEnd })) } as unknown as Plan;
  const key = storedKey(plan, (await getHome(user.id)).departures)!;
  await prisma.tripFare.createMany({ data: prices.map(([ago, euros]) => ({ tripId: id, key, live: true, day: serverToday() - ago * DAY, euros, minutes: 420, route: 'LIS-VIE VIE-LIS' })) });
}

/** Looks for flights from and to these airports only: `{ 'Home airports': 'FAO' }`, more than one as "FAO LIS". */
export async function flyFrom(choose: Locator, airports: Record<string, string>) {
  for (const [name, codes] of Object.entries(airports)) {
    await choose.locator('summary').filter({ hasText: name }).click();
    for (const box of await choose.getByRole('group', { name }).getByRole('checkbox', { name: /^[A-Z]{3}\b/ }).all()) {
      const label = await box.locator('xpath=..').innerText();
      await box.setChecked(codes.split(' ').includes(label.trim().slice(0, 3)));
    }
    await choose.locator('summary').filter({ hasText: name }).click();
  }
}
