/**
 * The price of the flights of the users' saved trips (#220), docs/FLIGHTS.md: looked up again and again until the
 * trip begins, a TripFare row for each look, and a message when it fell (lib/trips/fares.ts). A part of the flight
 * job (job.ts). Two sources, as for a concert:
 *
 *   free  Aviasales, every three days: what others found for exactly these days. Only there and back
 *         by the same airports, it knows no others.
 *   live  Ignav, every week, more often in the last three: also into one city and home from another.
 *         Paid, so one route a look, and never two looks a day for one trip.
 */
import { DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { distanceKm, NO_FLIGHT_KM } from '@/lib/distance';
import { getHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { trimNotifications } from '@/lib/notifications';
import { retryWrite } from '@/lib/retryWrite';
import { openPlan } from '@/lib/trips/address';
import { storedKey } from '@/lib/trips/fareRows';
import { byAir, dropOf } from '@/lib/trips/fares';
import { loadTrip } from '@/lib/trips/load';
import { wayProblems, waysOf, type Plan } from '@/lib/trips/rules';
import { tripPlans } from '@/lib/trips/saved';
import { holdTrip, tell, telegramAt } from '@/lib/trips/tell';
import { airport, arrivalAirports } from './airports';
import type { MonthRoutes, Paid } from './ask';
import { bestOffer, type Offer } from './offers';
import { MONTH_EVERY } from './rules';
import { ignavLegs, ignavRoundTrip, type Answer, type Leg } from './sources';
import { dayOf, landsFor, leavesAfter } from './tripDays';
import { euros, offerCost } from './view';

const HOUR = 3_600;
/** Airlines sell about eleven months ahead. */
const LAST_DAY_AHEAD = 330;
/** A user who tries out other days pays for the ones they keep. */
const SETTLED = HOUR;
/** The paid source once found nothing for a route: so long another one is tried first. */
const TRIED = 60 * DAY;

const nowSec = () => Math.floor(Date.now() / 1000);
const paidEvery = (daysAhead: number): number => (daysAhead <= 21 ? 3 : 7) * DAY;

interface Watched {
  id: number;
  userId: number;
  name: string;
  version: number;
  plan: Plan;
  key: string;
  /** "LIS": those the user leaves from. */
  departures: string[];
}
/** What was found; no price: nothing. */
interface Found {
  euros: number | null;
  minutes: number | null;
  route: string;
}

const routeText = (legs: Leg[]): string => legs.map((l) => `${l.from}-${l.to}`).join(' ');

/** The trips to come that take a flight. One that can't be made as it is planned has no price to look up. */
async function watched(now: number): Promise<Watched[]> {
  const today = serverToday(now);
  const trips = await prisma.trip.findMany({ where: { deletedAt: null, dayOut: { gte: today + 2 * DAY, lte: today + LAST_DAY_AHEAD * DAY } }, select: { id: true, userId: true }, orderBy: [{ dayOut: 'asc' }, { id: 'asc' }] });
  const list: Watched[] = [];
  for (const { id, userId } of trips) {
    const [saved] = await tripPlans({ id, userId });
    const data = saved && await loadTrip(userId, saved.plan, now);
    if (!data || 'problem' in data) continue;
    const plan = openPlan(saved.plan, data.concerts, data.rules, () => [], true).plan!;
    const [problems, air] = [wayProblems(plan), byAir(plan)];
    if (problems.there || problems.back || !(air.there || air.back)) continue;
    const { departures } = await getHome(userId);
    list.push({ id, userId, name: saved.name, version: saved.version, plan, key: storedKey(plan, departures)!, departures: departures.map((d) => d.code) });
  }
  return list;
}

/** Other flights than those asked for last: when to ask for them. Prices that are known already count. */
async function begin(trip: Watched, now: number): Promise<void> {
  const row = await prisma.trip.findUnique({ where: { id: trip.id }, select: { fareKey: true } });
  if (!row || row.fareKey === trip.key) return;
  const today = serverToday(now);
  const looks = await prisma.tripFare.findMany({ where: { tripId: trip.id }, orderBy: { day: 'desc' }, select: { key: true, live: true, day: true } });
  const last = (live: boolean, key?: string) => looks.find((l) => l.live === live && (key === undefined || l.key === key))?.day;
  const [seen, paid] = [last(false, trip.key), last(true, trip.key)];
  await retryWrite(() => prisma.trip.updateMany({
    where: { id: trip.id, fareKey: row.fareKey },
    data: {
      fareKey: trip.key,
      fareNextAt: seen === undefined ? 0 : seen + MONTH_EVERY,
      paidNextAt: paid !== undefined ? paid + paidEvery((trip.plan.out - today) / DAY) : last(true) === today ? today + DAY : row.fareKey === '' ? 0 : now + SETTLED,
    },
  }));
}

/** Take this look: false when it isn't due, or another process has it. */
const claim = async (trip: Watched, field: 'fareNextAt' | 'paidNextAt', now: number, next: number): Promise<boolean> =>
  (await retryWrite(() => prisma.trip.updateMany({ where: { id: trip.id, deletedAt: null, fareKey: trip.key, [field]: { lte: now } }, data: { [field]: next } }))).count > 0;

/** Keeps what a look found, and tells the user if that is a drop, both or neither. */
async function store(trip: Watched, live: boolean, found: Found, now: number): Promise<boolean> {
  const today = serverToday(now);
  const at = { tripId: trip.id, key: trip.key, live, day: today };
  const inTelegram = await telegramAt(trip.userId, now);
  const told = await retryWrite(() => prisma.$transaction(async (tx) => {
    const wanted = await holdTrip(tx, trip, 'price', today);
    // A trip that is deleted for good has no rows any more
    if (!wanted && !(await tx.trip.findUnique({ where: { id: trip.id }, select: { id: true } }))) return false;
    await tx.tripFare.upsert({ where: { tripId_key_live_day: at }, update: found, create: { ...at, ...found } });
    if (!wanted) return false;
    const drop = dropOf(await tx.tripFare.findMany({ where: { tripId: trip.id, key: trip.key }, orderBy: { day: 'asc' } }), today);
    if (!drop) return false;
    // Of the prices that are shown: today's is the one that was just found, or the last look of the other source
    await tx.tripFare.updateMany({ where: { tripId: trip.id, key: trip.key, day: today, euros: drop.to }, data: { told: true } });
    const less = Math.round((1 - drop.to / drop.from) * 100);
    await tell(tx, trip.userId, trip.id, `The flights for your trip “${trip.name}” are ${less}% cheaper now: ${euros(drop.to)} instead of ${euros(drop.from)}.`, now, inTelegram);
    return true;
  }));
  if (told) await trimNotifications(trip.userId);
  return told;
}

const suits = (o: Pick<Offer, 'outDay' | 'backDay' | 'landsAt' | 'leavesAt'>, { picks }: Plan): boolean => landsFor(o, picks[0].day) && leavesAfter(o, picks[picks.length - 1].last);

/** What others found for exactly these days; null: a route wasn't answered. */
async function askFree(routes: MonthRoutes, { plan, departures }: Watched): Promise<Found | null> {
  const [out, back] = [dayOf(plan.out), dayOf(plan.back)];
  const { city } = plan.picks[0];
  const to = arrivalAirports(city);
  const pairs = departures.filter((code) => distanceKm(airport(code)!, city) >= NO_FLIGHT_KM).flatMap((from) => to.filter((a) => a.code !== from).map((a) => [from, a.code]));
  const answers = await Promise.all(pairs.map(([from, a]) => routes.find(from, a, out.slice(0, 7), back.slice(0, 7))));
  if (answers.some((a) => a.kind !== 'ok')) return null;
  const offers = answers.flatMap((a) => (a.kind === 'ok' ? a.value : [])).filter((o) => o.outDay === out && o.backDay === back && suits(o, plan));
  const best = bestOffer(offers, (code) => to.find((a) => a.code === code)?.km ?? 0);
  if (!best) return { euros: null, minutes: null, route: '' };
  return { euros: best.price, minutes: best.outMinutes + best.backMinutes, route: `${best.from}-${best.to} ${best.to}-${best.from}` };
}

/** The flights to ask the paid source for, the likeliest first: as the plan has them, and from the other airports at home. */
function routesOf({ plan, departures }: Watched): Leg[][] {
  const { there, back } = waysOf(plan)!;
  const air = byAir(plan);
  const from = (air.there && there.from) || back.from || departures[0];
  return [from, ...departures.filter((code) => code !== from)].slice(0, 3).flatMap((home) => {
    const legs = [
      ...(air.there && there.to ? [{ from: home, to: there.to, day: dayOf(plan.out) }] : []),
      ...(air.back && back.to ? [{ from: back.to, to: home, day: dayOf(plan.back) }] : []),
    ];
    return legs.length === Number(air.there) + Number(air.back) && legs.every((l) => l.from !== l.to) ? [legs] : [];
  });
}

/** The best of what is on sale for these flights. */
async function askLive(paid: Paid, { plan }: Watched, legs: Leg[]): Promise<Answer<Omit<Found, 'route'>>> {
  const best = <T extends { price: number }>(offers: T[], cost: (o: T) => number): T | undefined => offers.sort((a, b) => cost(a) - cost(b))[0];
  if (legs.length === 2 && legs[0].from === legs[1].to && legs[0].to === legs[1].from) {
    const answer = await paid.ask((key) => ignavRoundTrip(key, legs[0].from, legs[0].to, legs[0].day, legs[1].day), true);
    if (answer.kind !== 'ok') return answer;
    const o = best(answer.value.filter((o) => suits(o, plan)), (o) => offerCost(o, 0));
    return { kind: 'ok', value: { euros: o?.price ?? null, minutes: o ? o.outMinutes + o.backMinutes : null } };
  }
  const answer = await paid.ask((key) => ignavLegs(key, legs), true);
  if (answer.kind !== 'ok') return answer;
  const { there } = byAir(plan);
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const [first, last] = [plan.picks[0], plan.picks[plan.picks.length - 1]];
  const fits = answer.value.filter((o) => legs.every((leg, i) => (there && i === 0
    ? landsFor({ outDay: leg.day, landsAt: o.landsAt[i] }, first.day) : leavesAfter({ backDay: leg.day, leavesAt: o.leavesAt[i] }, last.last))));
  const o = best(fits, (o) => offerCost({ price: o.price, outMinutes: sum(o.minutes), backMinutes: 0 }, 0));
  return { kind: 'ok', value: { euros: o?.price ?? null, minutes: o ? sum(o.minutes) : null } };
}

export interface TripsRun {
  /** Looks that were due, by source. */
  due: { free: number; live: number };
  summary?: string;
}

/** One pass over the trips, the next one first. */
export async function watchTrips(routes: MonthRoutes | null, paid: Paid | null, now = nowSec()): Promise<TripsRun> {
  const due = { free: 0, live: 0 };
  let [found, told] = [0, 0];
  const today = serverToday(now);
  const trips = await watched(now);
  for (const trip of trips) {
    await begin(trip, now);
    const row = await prisma.trip.findUnique({ where: { id: trip.id }, select: { fareNextAt: true, paidNextAt: true } });
    if (!row) continue;
    const keep = async (live: boolean, result: Found) => {
      if (result.euros !== null) found++;
      if (await store(trip, live, result, now)) told++;
    };

    const air = byAir(trip.plan);
    const isReturn = air.there && air.back && trip.plan.picks[0].city.key === trip.plan.picks[trip.plan.picks.length - 1].city.key;
    if (routes && isReturn && row.fareNextAt <= now) {
      due.free++;
      if (!routes.guard.paused && (await claim(trip, 'fareNextAt', now, now + 6 * HOUR))) {
        const seen = await askFree(routes, trip);
        if (seen) {
          await keep(false, seen);
          await prisma.trip.updateMany({ where: { id: trip.id, fareKey: trip.key }, data: { fareNextAt: now + MONTH_EVERY } });
        }
      }
    }

    if (!paid || row.paidNextAt > now) continue;
    const looks = await prisma.tripFare.findMany({ where: { tripId: trip.id, key: trip.key }, orderBy: { day: 'desc' } });
    const known = looks.find((l) => l.live && l.euros !== null) ?? looks.find((l) => !l.live && l.euros !== null);
    const options = routesOf(trip);
    const empty = new Set(looks.filter((l) => l.live && l.euros === null && l.day > today - TRIED).map((l) => l.route));
    // Always the same flights, or a change of the airport would look like one of the price
    const same = known && known.route && !empty.has(known.route) ? fromRoute(known.route, trip.plan) : null;
    const left = options.filter((legs) => !empty.has(routeText(legs)));
    const legs = same ?? left[0] ?? options[0];
    if (!legs) continue;
    due.live++;
    if (paid.guard.paused || !(await paid.room(2, true)) || !(await claim(trip, 'paidNextAt', now, now + DAY))) continue;
    const answer = await askLive(paid, trip, legs);
    if (answer.kind !== 'ok') continue; // tomorrow
    await keep(true, { ...answer.value, route: routeText(legs) });
    // Nothing there, and another airport to try: tomorrow, too
    const more = answer.value.euros === null && left.some((o) => routeText(o) !== routeText(legs));
    if (!more) await prisma.trip.updateMany({ where: { id: trip.id, fareKey: trip.key }, data: { paidNextAt: now + paidEvery((trip.plan.out - today) / DAY) } });
  }
  const summary = due.free + due.live > 0 ? `saved trips: ${trips.length} watched, ${found} price(s) found, ${told} message(s)` : undefined;
  if (summary) console.log(`[job=flights] ${summary}`);
  return { due, summary };
}

/** The flights of a stored route, on the days of this plan. */
function fromRoute(route: string, plan: Plan): Leg[] | null {
  const air = byAir(plan);
  const days = [...(air.there ? [plan.out] : []), ...(air.back ? [plan.back] : [])];
  const legs = route.split(' ').map((r, i) => ({ from: r.slice(0, 3), to: r.slice(4), day: dayOf(days[i] ?? 0) }));
  return legs.length === days.length ? legs : null;
}
