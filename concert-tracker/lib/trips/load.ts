/** The concerts a trip can be made of (#216), and the user's limits. Server only. */
import { resolveConcertId } from '@/lib/concertAlias';
import { homeAsCity, homeCountry } from '@/lib/closer';
import { dayWindowWhere, getRelevantConcerts } from '@/lib/concerts';
import { DAY_SECONDS as DAY, lastDay, serverToday } from '@/lib/concertDates';
import { artistsLabel, eventLine, lowestPrice, rowArtists } from '@/lib/concertRow';
import { distanceKm, flightHours, NO_FLIGHT_KM, type Departure, type Place } from '@/lib/distance';
import { airport, arrivalAirports, type NearAirport } from '@/lib/flights/airports';
import { flightsFor } from '@/lib/flights/read';
import type { Flight } from '@/lib/flights/view';
import { getRates } from '@/lib/exchangeRates';
import { getNews } from '@/lib/news';
import { getOwnCurrencies } from '@/lib/ownCurrencies';
import { prisma } from '@/lib/prisma';
import { daysNeeded, type Address } from './address';
import { getTripLimits } from './limits';
import { isEveningOut, rideEuros, rideHours, type City } from './rides';
import type { TripConcert, TripDays, TripRules, Way } from './rules';
import { visaFacts, type PassportInfo } from './visaSettings';

/** Why there is no trip around a concert. */
export type Problem =
  | 'home' // no home city in the settings
  | 'gone' // no such concert
  | 'over'
  | 'here' // it is in the home city, or an evening away from it
  | 'nowhere'; // nobody knows yet where its city is

export interface TripData {
  home: Place;
  rules: TripRules;
  concerts: TripConcert[];
  /** Concerts of the plan that it can't hold: nobody knows yet where their city is. */
  nowhere: { id: number; who: string; city: string }[];
  /** The days whose concerts these are. */
  loaded: TripDays;
  /** Whose rules `rules.visas` are; null: the user hasn't said which passport they have. */
  passport: PassportInfo | null;
  /** Of these concerts, those that came onto the user's list after `newSince`. */
  fresh: number[];
  /** What the user has saved on days of these concerts, this trip itself included. */
  trips: (TripDays & { id: number; name: string })[];
  /** To enter a price in (#391): the currencies the user has added, and the country they live in, "pt". */
  currencies: { own: string[]; home: string | null };
}

/** Without a fare seen for the city: about what the cheapest ones cost for the distance, one way. */
const guessEuros = (km: number): number => Math.round(30 + km * 0.025);

const landsIn = (code?: string): string | null => (code && airport(code)?.country.toLowerCase()) || null;

/** How far away the other concert in a city may be whose fare counts for this one, too. */
const FARE_DAYS = 30;

function wayTo(city: City, km: number, home: Place, departures: Departure[], flight: Flight | null): Way {
  const from = homeAsCity(home, city.country);
  const hours = rideHours(from, city);
  const land: Way | null = hours === Infinity ? null : { by: 'land', hours, hoursOut: hours, euros: rideEuros(from, city), basis: 'guess', from: null, to: null, lands: null, airportKm: 0, fareDays: null, ahead: 0 };
  const near = arrivalAirports(city);
  const main = (list: NearAirport[]): NearAirport | undefined => list.find((a) => a.large) ?? list[0];
  const leaves = departures.flatMap((d) => airport(d.code) ?? []).map((a) => ({ code: a.code, km: distanceKm(home, a) })).sort((a, b) => a.km - b.km);
  /** One of the airports at home. By sea only the nearest is: the next island's may be among those the user leaves from. */
  const atHome = (code?: string) => leaves.some((a, i) => a.code === code && (i === 0 || (land !== null && a.km < NO_FLIGHT_KM)));
  // One goes to that airport by train anyway: then on to the city, not into the air
  if (land && (km < NO_FLIGHT_KM || atHome(main(near)?.code))) return land;
  const kmFrom = Object.fromEntries(near.map((a) => [a.code, Math.round(a.km)]));
  const ahead = Math.round((city.lon - home.lon) / 15);
  if (flight && !atHome(flight.to)) {
    return { by: 'air', hours: Math.max(flight.outMinutes, flight.backMinutes) / 60, hoursOut: flight.outMinutes / 60, euros: flight.price / 2, basis: 'fare', from: flight.from, to: flight.to, lands: landsIn(flight.to), airportKm: flight.toKm, kmFrom, fareDays: { out: flight.outDay, back: flight.backDay }, ahead };
  }
  const to = main(near.filter((a) => !atHome(a.code)));
  return { by: 'air', hours: flightHours(km), hoursOut: flightHours(km), euros: guessEuros(km), basis: 'guess', from: departures.find((d) => d.code !== to?.code)?.code ?? null, to: to?.code ?? null, lands: landsIn(to?.code), airportKm: to?.km ?? 0, kmFrom, fareDays: null, ahead };
}

/** Old ids of concerts that were merged become those of the ones that are left. */
export async function currentIds(ids: number[]): Promise<number[]> {
  return Array.from(new Set(await Promise.all(ids.map(resolveConcertId))));
}

/**
 * What a plan needs: the user's concerts around the ones it is about, and those it names
 * whatever their artists and country (a friend's concert). `address`: with currentIds(). `newSince`: for `fresh`.
 */
export async function loadTrip(userId: number, address: Address, now = Math.floor(Date.now() / 1000), newSince = Infinity): Promise<TripData | { problem: Problem }> {
  const today = serverToday(now);
  const names = Array.from(new Set([...address.must, ...address.picks]));
  const named = await prisma.concert.findMany({ where: { id: { in: names } }, select: { id: true, dateStart: true, dateEnd: true } });
  const about = named.filter((c) => address.must.includes(c.id));
  if (about.length === 0 && !address.days) return { problem: 'gone' };
  if (about.length > 0 && !address.days && about.every((c) => c.dateStart <= today)) return { problem: 'over' };

  const loaded = daysNeeded(about.map((c) => ({ day: c.dateStart, last: lastDay(c) })), address, today);
  // Some days more, for their fares: a concert has the same one in every plan, whatever days that is about
  const wide = { out: Math.max(today, loaded.out - FARE_DAYS * DAY), back: loaded.back + FARE_DAYS * DAY };
  // What they are going to comes too, wherever it is: a trip must not be planned over it unnoticed
  const going = await prisma.userConcert.findMany({
    where: { userId, status: 'GOING', concert: { delistedAt: null, ...dayWindowWhere(wide.out, wide.back) } }, select: { concertId: true },
  });
  const goingIds = new Set(going.map((g) => g.concertId));
  const [{ concerts: found, home: info }, limits, visas, rates, own, trips] = await Promise.all([
    getRelevantConcerts(userId, { startDate: wide.out, endDate: wide.back, alsoIds: [...names, ...Array.from(goingIds)] }),
    getTripLimits(userId),
    visaFacts(userId),
    getRates(),
    getOwnCurrencies(userId),
    prisma.trip.findMany({ where: { userId, deletedAt: null, dayOut: { lte: loaded.back }, dayBack: { gte: loaded.out } }, select: { id: true, name: true, dayOut: true, dayBack: true }, orderBy: [{ dayOut: 'asc' }, { id: 'asc' }] }),
  ]);
  const { home, nearHours, departures } = info;
  if (!home) return { problem: 'home' };

  const flights = await flightsFor(departures, found, now);
  const key = (c: any): number => c.cityMapping.cityNormalizedId;
  const seen = new Map<number, { day: number; flight: Flight }[]>();
  for (const c of found) {
    const flight = flights.get(c.id)?.flight;
    if (flight) seen.set(key(c), [...(seen.get(key(c)) ?? []), { day: c.dateStart, flight }]);
  }
  /** The best flight known for this concert, else for the nearest day of another one in the city: the cheaper one of two as near. */
  const flightTo = (c: any): Flight | null => {
    const own = flights.get(c.id)?.flight;
    if (own) return own;
    const off = (day: number) => Math.abs(day - c.dateStart);
    const near = (seen.get(key(c)) ?? []).filter((o) => off(o.day) <= FARE_DAYS * DAY);
    return near.sort((a, b) => off(a.day) - off(b.day) || a.flight.price - b.flight.price)[0]?.flight ?? null;
  };
  const concerts = found.filter((c) => names.includes(c.id) || (c.dateStart <= loaded.back && lastDay(c) >= loaded.out));

  // A plan that was made keeps its concerts, also those of a trip that has begun
  const usable = concerts.filter((c) => c.distanceKm !== null && ((c.dateStart > today && !isEveningOut(c.distanceKm)) || (address.days && names.includes(c.id))));
  if (about.length > 0 && !address.days && !usable.some((c) => address.must.includes(c.id))) {
    const c = concerts.find((o) => address.must.includes(o.id));
    return { problem: !c || c.dateStart <= today ? 'over' : c.distanceKm === null ? 'nowhere' : 'here' };
  }
  const list = usable.map((c): TripConcert => {
    const artists = rowArtists(c);
    const city: City = {
      key: key(c), name: c.cityMapping.originalCity, country: (c.countryObj?.code ?? '').toLowerCase(), countryName: c.countryObj?.name ?? '',
      lat: c.cityMapping.latitude, lon: c.cityMapping.longitude,
    };
    return {
      id: c.id,
      who: artistsLabel(artists) || c.eventName,
      what: eventLine(c, artists),
      day: c.dateStart,
      last: lastDay(c),
      city,
      venue: c.venue,
      status: c.status,
      delisted: c.delistedAt !== null,
      acts: c.artists.filter((a: any) => a.artist.followed).map(({ artist: a }: any) => ({ id: a.id, favorite: a.favorite, plays: a.playcount })),
      ticket: lowestPrice(c.ticketLinks, c.eventUrl, 'EUR'), // the sum is in euros
      way: wayTo(city, c.distanceKm, home, departures, flightTo(c)),
    };
  });
  const countries = new Set(list.flatMap((c) => [c.city.country, c.way.lands ?? '']).filter(Boolean));
  const news = newSince === Infinity ? null : await getNews(userId, concerts, newSince);
  return {
    home,
    currencies: { own, home: (homeCountry(home) ?? departures[0]?.country)?.toLowerCase() ?? null },
    fresh: news ? list.flatMap(({ id }) => (news.has(id) ? id : [])) : [],
    passport: visas && visas.passport,
    rules: {
      ...limits, rates, nearHours, today, visas: visas && Object.fromEntries(Array.from(countries, (code) => [code, visas.entryFor(code)])),
      // Also some days before and after: the plan's days can be moved (#392)
      going: found.filter((c) => goingIds.has(c.id)).map((c) => ({
        id: c.id, who: artistsLabel(rowArtists(c)) || c.eventName, city: c.cityMapping.originalCity, day: c.dateStart, last: lastDay(c), atHome: c.distanceKm !== null && isEveningOut(c.distanceKm),
      })),
    },
    loaded,
    trips: trips.map(({ dayOut: out, dayBack: back, ...t }) => ({ ...t, out, back })),
    nowhere: concerts.filter((c) => c.distanceKm === null && address.days && address.picks.includes(c.id)).map((c) => ({ id: c.id, who: artistsLabel(rowArtists(c)) || c.eventName, city: c.cityMapping.originalCity })),
    concerts: list,
  };
}
