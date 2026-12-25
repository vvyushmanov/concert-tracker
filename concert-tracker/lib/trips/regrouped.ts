/**
 * What saved trips keep by a city's number, when the city's spellings go to another city (#346, lib/regroup.ts): the ways
 * their tickets are for, and the flights whose prices were looked up. Server only.
 */
import type { Prisma } from '@prisma/client';
import { rekeyed } from './fares';
import { readTickets, storeTickets, type Ticket, type TicketLeg } from './tickets';

/**
 * `moved`: the spellings (CityMapping) that have just gone to another city, each with the one it was in. For the
 * transaction that has moved them. A city may be split: which part a way is to, the trip's own concerts say.
 */
export async function followCities(tx: Prisma.TransactionClient, moved: Map<number, number>): Promise<void> {
  if (moved.size === 0) return;
  const trips = await tx.trip.findMany({
    where: { concerts: { some: { concert: { cityMappingId: { in: [...moved.keys()] } } } }, OR: [{ tickets: { not: null } }, { fareKey: { not: '' } }, { fares: { some: {} } }] },
    select: {
      id: true, tickets: true, fareKey: true, fares: { distinct: ['key'], select: { key: true } },
      concerts: { select: { concert: { select: { dateStart: true, dateEnd: true, cityMappingId: true, cityMapping: { select: { cityNormalizedId: true } } } } } },
    },
  });
  for (const trip of trips) {
    const shows = trip.concerts.map(({ concert: c }) => ({ was: moved.get(c.cityMappingId) ?? c.cityMapping.cityNormalizedId, is: c.cityMapping.cityNormalizedId, first: c.dateStart, last: c.dateEnd }))
      .sort((a, b) => a.first - b.first);
    /** One gets there for the next concert, and leaves after the last one. */
    const now = (city: number, day: number, there: boolean): number => {
      const its = shows.filter((s) => s.was === city);
      return ((there ? its.find((s) => s.last >= day) ?? its.at(-1) : its.findLast((s) => s.first <= day) ?? its[0])?.is) ?? city;
    };
    const leg = (l: TicketLeg): TicketLeg => ({ ...l, start: l.start === 'home' ? l.start : now(l.start, l.day, false), end: l.end === 'home' ? l.end : now(l.end, l.day, true) });
    const old = readTickets(trip.tickets);
    // Between a suburb and its city there is no way any more
    const tickets = old.map((t): Ticket => ({ ...t, legs: t.legs.map(leg) })).filter((t) => t.legs.every((l) => l.start !== l.end));
    const changed = JSON.stringify(tickets) !== JSON.stringify(old);
    const fareKey = rekeyed(trip.fareKey, now);
    if (changed || fareKey !== trip.fareKey) {
      // A page that is open has the old numbers: what it sends is refused, as after a change on another device
      await tx.trip.update({ where: { id: trip.id }, data: { fareKey, ...(changed && { tickets: storeTickets(tickets), version: { increment: 1 } }) } });
    }
    const keys = trip.fares.map((f) => f.key);
    for (const key of keys) {
      const next = rekeyed(key, now);
      if (next !== key && !keys.includes(next)) await tx.tripFare.updateMany({ where: { tripId: trip.id, key }, data: { key: next } });
    }
  }
}
