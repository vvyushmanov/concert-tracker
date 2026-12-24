/** The stored prices of a trip's flights (#220). Server only. */
import type { Departure } from '@/lib/distance';
import { prisma } from '@/lib/prisma';
import { fareKey, fareOf, type Fare } from './fares';
import type { Plan } from './rules';

/** As they are stored: another airport at home is another price, too. Null without a concert. */
export const storedKey = (plan: Plan, departures: Departure[]): string | null =>
  plan.picks.length === 0 ? null : `${fareKey(plan)} ${departures.map((d) => d.code).sort().join('+')}`;

/** How the price of this plan's flights went. */
export async function readFare(tripId: number, plan: Plan, departures: Departure[], today: number): Promise<Fare | null> {
  const key = storedKey(plan, departures);
  return key === null ? null : fareOf(fareKey(plan), await prisma.tripFare.findMany({ where: { tripId, key }, orderBy: { day: 'asc' } }), today);
}
