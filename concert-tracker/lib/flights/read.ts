/** The flights to show with a user's concerts (#39), from what the job stored (lib/flights/job.ts). Server only. */
import { prisma } from '@/lib/prisma';
import { serverToday } from '@/lib/concertDates';
import { distanceKm, NO_FLIGHT_KM, type Departure } from '@/lib/distance';
import { airport } from './airports';
import { OTHER_DAYS_EURO } from './offers';
import { maxAge, tripKey, type Kind } from './rules';
import { dayOf, daysKey, readSearched, tripDays, type Searched } from './tripDays';
import { offerCost, type Flight, type FlightInfo } from './view';

interface ConcertPlace {
  id: number;
  cityMappingId: number;
  dateStart: number;
  dateEnd: number;
  delistedAt: number | null;
  cityMapping: { latitude: number | null; longitude: number | null };
  /** From the user's home. The offers are shared: a neighbour of another city may fly to a concert this user drives to. */
  distanceKm: number | null;
}

const DAY = 86_400;

/**
 * The best flight per concert from any of the user's airports: price and time
 * decide, and an offer for other days counts as dearer. A live search has the
 * last word on the days it covered: what others found from that airport counts only
 * if it suits the concert, on days the search left out, or knows a price for that
 * doesn't rule it out (#117). Concerts with nothing to say are not in the map.
 */
export async function flightsFor(departures: Departure[], concerts: ConcertPlace[], now = Math.floor(Date.now() / 1000)): Promise<Map<number, FlightInfo>> {
  const result = new Map<number, FlightInfo>();
  const today = serverToday(now);
  const shown = new Map(concerts.filter((c) => c.delistedAt === null && c.dateStart >= today && c.distanceKm !== null && c.distanceKm >= NO_FLIGHT_KM).map((c) => [c.id, c]));
  if (departures.length === 0 || shown.size === 0) return result;

  const rows = await prisma.flightOffer.findMany({
    where: { concertId: { in: Array.from(shown.keys()) }, origin: { in: departures.map((d) => d.code) }, checkedAt: { not: null } },
  });
  const usable = rows.filter((r) => {
    const c = shown.get(r.concertId)!;
    return r.tripKey === tripKey(c) && now - r.checkedAt! <= maxAge(r.kind as Kind, (c.dateStart - serverToday(r.checkedAt!)) / DAY);
  });

  const best = new Map<number, { flight: Flight; cost: number }>();
  /** What our own search from an airport covered, when it found a flight. */
  const searched = new Map<string, { days: Searched; to: string; at: number }>();
  /** When our own search from an airport found none. */
  const none = new Map<string, number>();
  // Live rows first: they decide which of the month's offers still count.
  for (const r of usable.sort((a, b) => Number(b.kind === 'live') - Number(a.kind === 'live'))) {
    const c = shown.get(r.concertId)!;
    const from = airport(r.origin);
    const to = r.destination ? airport(r.destination) : undefined;
    const key = `${c.id} ${r.origin}`;
    if (r.kind === 'live' && r.price === null) {
      none.set(key, r.checkedAt!);
      const known = result.get(c.id)?.noneCheckedAt ?? 0;
      result.set(c.id, { flight: null, noneCheckedAt: Math.max(known, r.checkedAt!) });
    }
    if (!from || !to || r.price === null || r.outMinutes === null || r.backMinutes === null || r.outStops === null || r.backStops === null) continue;
    if (r.outDay === null || r.backDay === null || r.outDay <= today || r.pricedAt === null) continue;
    const days = daysKey(dayOf(r.outDay), dayOf(r.backDay));
    if (r.kind === 'live') {
      const { out, back } = tripDays(c);
      searched.set(key, { days: readSearched(r.searched).set(daysKey(out, back), Infinity).set(days, Infinity), to: to.code, at: r.checkedAt! });
    } else if (searched.has(key)) {
      const ours = searched.get(key)!;
      const lowest = ours.days.get(days) ?? 0;
      // A lowest price says nothing of what was found later, or of another airport.
      if (!r.fits || lowest === Infinity || (lowest > r.price && r.pricedAt <= ours.at && to.code === ours.to)) continue;
    }

    const { latitude: lat, longitude: lon } = c.cityMapping;
    const flight: Flight = {
      from: from.code, fromCity: from.city, to: to.code, toCity: to.city,
      toKm: lat === null || lon === null ? 0 : Math.round(distanceKm(to, { lat, lon })),
      price: r.price, outMinutes: r.outMinutes, backMinutes: r.backMinutes, outStops: r.outStops, backStops: r.backStops,
      outDay: r.outDay, firstNight: r.firstNight, backDay: r.backDay, live: r.kind === 'live', fits: r.fits, airline: r.airline, pricedAt: r.pricedAt,
    };
    const cost = offerCost(flight, flight.toKm) + (flight.fits ? 0 : OTHER_DAYS_EURO);
    if (cost < (best.get(c.id)?.cost ?? Infinity)) best.set(c.id, { flight, cost });
  }
  best.forEach(({ flight }, id) => {
    // That another airport has none says nothing about this flight.
    result.set(id, { flight, noneCheckedAt: none.get(`${id} ${flight.from}`) ?? null });
  });
  return result;
}
