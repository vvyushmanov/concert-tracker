/**
 * Stored shows, and what a search has said of them, as findEvening() (lib/sameEvening.ts) compares the two. Reads only.
 */
import type { CityMapping, Prisma } from '@prisma/client';
import { resolveCountry } from '@/lib/countryNames';
import { findEvening, mayBe, type Evening, type Found, type StoredShow } from '@/lib/sameEvening';
import { fold, isListing, lineupOf } from '@/lib/sameShow';
import { readSaid, saidBy, type StoredSaid } from './said';

type Db = Prisma.TransactionClient;

/** A row of a search: `web:<artist's id>:<day it was first found on>`, with `:2` behind it when another one has that name. */
export const FOUND = 'web:';
export const foundId = (artistId: number, day: string, nth = 1): string => `${FOUND}${artistId}:${day}${nth > 1 ? `:${nth}` : ''}`;
export const isFoundId = (sourceId: string): boolean => sourceId.startsWith(FOUND);
export const artistOf = (sourceId: string): number => Number(sourceId.split(':')[1]);

export type Shown = StoredShow & {
  id: number;
  /** What a search has said of it, for each artist: on which days, and in which city (CityNormalized; null: not stored). */
  askedAbout: { artistId: number; start: number; end: number; cityId: number | null }[];
};

type City = Pick<CityMapping, 'cityNormalizedId' | 'countryId' | 'latitude' | 'longitude'>;
/** What a concert shows, or what somebody says of one. */
type Says = { dateStart: number; dateEnd: number | null; venue: string | null; eventName: string | null };

async function spellingsOf(db: Db, cityIds: number[]): Promise<Map<number, string[]>> {
  const names = new Map<number, string[]>();
  for (const { cityNormalizedId: id, originalCity } of await db.cityMapping.findMany({ where: { cityNormalizedId: { in: [...new Set(cityIds)] } }, select: { cityNormalizedId: true, originalCity: true } })) {
    names.set(id, [...(names.get(id) ?? []), originalCity]);
  }
  return names;
}

async function eveningsOf<T extends { says: Says; city: City }>(db: Db, all: T[]): Promise<(T & { evening: Evening })[]> {
  const names = await spellingsOf(db, all.map((o) => o.city.cityNormalizedId));
  return all.map((o) => {
    const { says: { dateStart: start, dateEnd, venue, eventName }, city: { countryId, cityNormalizedId: cityId, latitude: lat, longitude: lon } } = o;
    return { ...o, evening: {
      start, end: dateEnd ?? start, venue: venue ?? '', eventName: eventName ?? '', countryId, cityId, cityNames: names.get(cityId) ?? [],
      at: lat === null || lon === null ? null : { lat, lon },
    } };
  });
}

export const eveningOf = async (db: Db, says: Says, city: City): Promise<Evening> => (await eveningsOf(db, [{ says, city }]))[0].evening;

const SHOW = {
  id: true, eventName: true, venue: true, dateStart: true, dateEnd: true, performers: true,
  cityMapping: { select: { cityNormalizedId: true, countryId: true, latitude: true, longitude: true } },
  sources: { select: { sourceId: true, said: true } },
} satisfies Prisma.ConcertSelect;

/** The shows of a country on these days. */
export async function showsBetween(db: Db, countryId: number, { start, end }: { start: number; end: number }): Promise<Shown[]> {
  const concerts = await db.concert.findMany({ where: { countryId, dateStart: { lte: end }, dateEnd: { gte: start } }, orderBy: { id: 'asc' }, select: SHOW });
  const cities = await citiesSaid(db, countryId, concerts.flatMap((c) => c.sources));
  return (await eveningsOf(db, concerts.map((c) => ({ c, says: c, city: c.cityMapping })))).map(({ c, evening }) => ({
    ...evening, id: c.id, lineup: lineupOf(c.performers), ...saidOf(c.sources, cities),
  }));
}
type Row = { sourceId: string; said: string | null };

/** The cities that a search names in these rows, by their spelling. */
async function citiesSaid(db: Db, countryId: number, rows: Row[]): Promise<Map<string, number>> {
  const spellings = new Set(rows.flatMap((s) => (isFoundId(s.sourceId) ? readSaid(s.said)?.city ?? [] : [])));
  if (spellings.size === 0) return new Map();
  const cities = await db.cityMapping.findMany({ where: { countryId, originalCity: { in: [...spellings] } }, select: { originalCity: true, cityNormalizedId: true } });
  return new Map(cities.map((c) => [fold(c.originalCity), c.cityNormalizedId]));
}

/** What its sources are says how much it knows. */
const saidOf = (sources: Row[], cities: Map<string, number>): Pick<Shown, 'wholeBill' | 'askedAbout'> => ({
  wholeBill: sources.some((s) => isListing(s.sourceId)),
  askedAbout: sources.flatMap(({ sourceId, said: text }) => {
    const said = isFoundId(sourceId) ? readSaid(text) : null;
    if (!said) return [];
    const { dateStart: start, dateEnd } = saidBy(said);
    return [{ artistId: artistOf(sourceId), start, end: dateEnd ?? start, cityId: cities.get(fold(said.city)) ?? null }];
  }),
});

/** A concert as some of its sources tell it, for the comparison. */
export async function shownAs(db: Db, id: number, says: Says & { performers: string }, city: City, sources: Row[]): Promise<Shown> {
  return { ...await eveningOf(db, says, city), id, lineup: lineupOf(says.performers), ...saidOf(sources, await citiesSaid(db, city.countryId, sources)) };
}

/**
 * Which of these shows is what was found of this artist? Its id, or null (findEvening). Not one where the search has them
 * on the same day in another city: they play twice that day, and it is the other one. On another day it may be: a page
 * that lists the days of a festival names it once for each.
 */
export function placeOf(found: Found, artistId: number, shows: Shown[]): number | null {
  const other = (a: Shown['askedAbout'][number]) => a.artistId === artistId && a.cityId !== found.cityId && a.start <= found.end && a.end >= found.start;
  const may = shows.filter((s) => s.cityId === found.cityId || !s.askedAbout.some(other));
  const i = findEvening(found, may);
  return i === null ? null : may[i].id;
}

/**
 * Which of an artist's rows is about this evening? Not one in a city that the same answer names, too: that is the other
 * show's. What an admin has called wrong is about its own place only: when this one is elsewhere for sure, the artist plays there.
 */
export async function rowOf<R extends Row & { wrongAt: number | null }>(db: Db, found: Found, rows: R[], elsewhere: number[]): Promise<R | null> {
  const those: { row: R; show: StoredShow }[] = [];
  for (const row of rows) {
    const evening = await foundBy(db, row);
    if (!evening || elsewhere.includes(evening.cityId)) continue;
    const show = { ...evening, lineup: [fold(evening.artist)], wholeBill: false };
    const isElsewhere = found.at !== null && show.at !== null && mayBe(found, [show], false).length === 0;
    if (row.wrongAt === null || !isElsewhere) those.push({ row, show });
  }
  // Two of their rows for one evening, when an answer had named two days of a festival and this one names them all: the first
  const [first] = mayBe(found, those.map((t) => t.show));
  return first === undefined ? null : those[first].row;
}

/** What somebody has said of an artist's concert, as if it were found now. Null: its city isn't stored. */
export async function foundOf(db: Db, artist: string, said: StoredSaid): Promise<Found | null> {
  const city = await db.cityMapping.findFirst({ where: { originalCity: said.city, countryObj: { OR: [{ name: said.country }, { code: resolveCountry(said.country)?.code ?? '' }] } } });
  return city && { artist, ...await eveningOf(db, saidBy(said), city) };
}

/** The same of a stored row. Null: its artist is gone, too. */
export async function foundBy(db: Db, row: Row): Promise<Found | null> {
  const said = readSaid(row.said);
  const artist = said && await db.artist.findUnique({ where: { id: artistOf(row.sourceId) }, select: { name: true } });
  return artist && foundOf(db, artist.name, said);
}
