/** The flights to show with a user's concerts (#39), from what the job stored (lib/flights/job.ts). Server only. */
import { prisma } from '@/lib/prisma';
import { serverToday } from '@/lib/concertDates';
import { distanceKm, NO_FLIGHT_KM, type Departure } from '@/lib/distance';
import { airport } from './airports';
import { OTHER_DAYS_EURO } from './offers';
import { maxAge, tripKey, type Kind } from './rules';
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
 * The best flight per concert from any of the user's airports. From one
 * airport a live offer beats what others found; between airports price and time
 * decide, and an offer for other days counts as dearer. Concerts with nothing
 * to say are not in the map.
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
  const live = new Set<string>();
  // Live rows first: they decide which of the month's offers still count.
  for (const r of usable.sort((a, b) => Number(b.kind === 'live') - Number(a.kind === 'live'))) {
    const c = shown.get(r.concertId)!;
    const from = airport(r.origin);
    const to = r.destination ? airport(r.destination) : undefined;
    if (r.kind === 'live' && r.price === null) {
      const known = result.get(c.id)?.noneCheckedAt ?? 0;
      result.set(c.id, { flight: null, noneCheckedAt: Math.max(known, r.checkedAt!) });
    }
    if (!from || !to || r.price === null || r.outMinutes === null || r.backMinutes === null || r.outStops === null || r.backStops === null) continue;
    if (r.outDay === null || r.backDay === null || r.outDay <= today || r.pricedAt === null) continue;
    const key = `${c.id} ${r.origin}`;
    if (r.kind === 'live') live.add(key);
    else if (live.has(key)) continue;

    const { latitude: lat, longitude: lon } = c.cityMapping;
    const flight: Flight = {
      from: from.code, fromCity: from.city, to: to.code, toCity: to.city,
      toKm: lat === null || lon === null ? 0 : Math.round(distanceKm(to, { lat, lon })),
      price: r.price, outMinutes: r.outMinutes, backMinutes: r.backMinutes, outStops: r.outStops, backStops: r.backStops,
      outDay: r.outDay, backDay: r.backDay, live: r.kind === 'live', fits: r.fits, airline: r.airline, pricedAt: r.pricedAt,
    };
    const cost = offerCost(flight, flight.toKm) + (flight.fits ? 0 : OTHER_DAYS_EURO);
    if (cost < (best.get(c.id)?.cost ?? Infinity)) best.set(c.id, { flight, cost });
  }
  best.forEach(({ flight }, id) => {
    // One airport with a live offer: that another has none is no news.
    result.set(id, { flight, noneCheckedAt: flight.live ? null : (result.get(id)?.noneCheckedAt ?? null) });
  });
  return result;
}
