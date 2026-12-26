/** The trips a user has saved (#217). Every question names its user: nobody else gets an answer. What friends see of them: friends.ts. Server only. */
import { lastDay, serverToday } from '@/lib/concertDates';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import type { Prisma } from '@prisma/client';
import { openPlan, readAddress, type Address } from './address';
import { getHome } from '@/lib/homeCity';
import { costsOf } from './costs';
import { readFare } from './fareRows';
import { currentIds, loadTrip } from './load';
import { daysOf, visasFor, type TripDays } from './rules';
import { SEEN, TELL_FIELD, TELLS, type Tells } from './tell';
import { readStays, storeStays, type PaidStay } from './stays';
import { readTickets, storeTickets, type Ticket } from './tickets';
import { citiesOf, dayText, nowhereText } from './view';
import type { Visa } from './visas';

/** What the user made of a trip: always with days. */
export type SavedPlan = Address & { days: TripDays };

export interface SavedTrip {
  id: number;
  name: string;
  notes: string | null;
  plan: SavedPlan;
  /** What they chose for its ways (#358). */
  tickets: Ticket[];
  /** What they paid for housing (#391). */
  stays: PaidStay[];
  /** Of the plan and the tickets: a change says which one it was made to. */
  version: number;
  createdAt: number;
  /** What the user is told about it (#220). */
  tells: Tells;
  /** Concerts they don't want in it. */
  turnedDown: number[];
}

export const MAX_NAME = 100;
export const MAX_NOTES_BYTES = 65_535; // TEXT
/** So long a deleted trip can come back. */
const UNDO_S = 86_400;

const nowSec = () => Math.floor(Date.now() / 1000);

/** A name as sent by the browser; null when it is none. */
export function parseName(v: unknown): string | null {
  const name = typeof v === 'string' ? v.trim() : '';
  return name && Array.from(name).length <= MAX_NAME ? name : null;
}
/** Notes as sent by the browser, blank ones as null; undefined when they are none. */
export function parseNotes(v: unknown): string | null | undefined {
  if (v !== null && typeof v !== 'string') return undefined;
  const notes = v?.trim() || null;
  return notes && Buffer.byteLength(notes) > MAX_NOTES_BYTES ? undefined : notes;
}

/** A plan as sent by the browser, written like the address of its page; null without days. */
export function parsePlan(v: unknown): SavedPlan | null {
  const plan = readAddress(new URLSearchParams(typeof v === 'string' ? v : ''));
  return plan.days && { ...plan, days: plan.days };
}

/** Its concerts as they are stored: by today's ids and as they are today, without those nobody knows. */
export async function rowsOf({ must, picks }: Pick<SavedPlan, 'must' | 'picks'>): Promise<{ concertId: number; must: boolean; knownDay: number; knownCityId: number }[]> {
  const [ids, musts] = await Promise.all([currentIds(picks), currentIds(must)]);
  const known = await prisma.concert.findMany({ where: { id: { in: ids } }, select: { id: true, dateStart: true, cityMappingId: true } });
  return known.map((c) => ({ concertId: c.id, must: musts.includes(c.id), knownDay: c.dateStart, knownCityId: c.cityMappingId }));
}

/** Those of the concerts that have no mark of the user become Interested → how many. */
async function markInterested(tx: Prisma.TransactionClient, userId: number, concertIds: number[], now: number): Promise<number> {
  const theirs = { userId, concertId: { in: concertIds } };
  const { count } = await tx.userConcert.updateMany({ where: { ...theirs, status: 'NONE' }, data: { status: 'INTERESTED', updatedAt: now } });
  const known = new Set((await tx.userConcert.findMany({ where: theirs, select: { concertId: true } })).map((c) => c.concertId));
  const fresh = concertIds.filter((id) => !known.has(id));
  await tx.userConcert.createMany({ data: fresh.map((concertId) => ({ userId, concertId, status: 'INTERESTED' as const, createdAt: now, updatedAt: now })) });
  return count + fresh.length;
}

/** A new trip of theirs → its id, and how many of its concerts had no mark and are Interested now. `groupId`: of the friend's trip they joined (#221). */
export async function insertTrip(
  tx: Prisma.TransactionClient, trip: { userId: number; name: string; days: TripDays; tickets?: Ticket[]; stays?: PaidStay[]; groupId?: number }, rows: Awaited<ReturnType<typeof rowsOf>>, now: number,
): Promise<{ id: number; marked: number }> {
  const { userId, name, days, tickets = [], stays = [], groupId } = trip;
  const { id } = await tx.trip.create({
    data: { userId, name, groupId, tickets: storeTickets(tickets), stays: storeStays(stays), dayOut: days.out, dayBack: days.back, createdAt: now, updatedAt: now, newSince: now, concerts: { create: rows } }, select: { id: true },
  });
  return { id, marked: await markInterested(tx, userId, rows.map((r) => r.concertId), now) };
}

/** → its id, and how many of its concerts had no mark and are Interested now; null when none of them is left. */
export const saveTrip = (userId: number, name: string, plan: SavedPlan, tickets: Ticket[] = [], stays: PaidStay[] = []): Promise<{ id: number; marked: number } | null> =>
  retryWrite(async () => {
    const rows = await rowsOf(plan);
    if (rows.length === 0) return null;
    return prisma.$transaction((tx) => insertTrip(tx, { userId, name, days: plan.days, tickets, stays }, rows, nowSec()));
  });

const FIELDS = { id: true, name: true, notes: true, tickets: true, stays: true, dayOut: true, dayBack: true, version: true, createdAt: true, concerts: { select: { concertId: true, must: true } } } as const;
const planOf = (t: { dayOut: number; dayBack: number; concerts: { concertId: number; must: boolean }[] }): SavedPlan => ({
  must: t.concerts.filter((c) => c.must).map((c) => c.concertId), length: null, days: { out: t.dayOut, back: t.dayBack }, picks: t.concerts.map((c) => c.concertId),
});

export async function getTrip(userId: number, id: number): Promise<SavedTrip | null> {
  const t = await prisma.trip.findFirst({
    where: { id, userId, deletedAt: null }, select: { ...FIELDS, remindVisa: true, remindGone: true, remindNear: true, remindPrice: true, told: { where: { what: { startsWith: SEEN } }, select: { what: true } } },
  });
  return t && {
    id: t.id, name: t.name, notes: t.notes, plan: planOf(t), tickets: readTickets(t.tickets), stays: readStays(t.stays), version: t.version, createdAt: t.createdAt,
    tells: Object.fromEntries(TELLS.map((k) => [k, t[TELL_FIELD[k]]])) as Tells, turnedDown: await currentIds(t.told.map((r) => Number(r.what.slice(SEEN.length)))),
  };
}

/** Of one user or of all of them, for the jobs: the trips that aren't deleted. */
export const tripPlans = async (where: Prisma.TripWhereInput) =>
  // The release before this one saves a trip without `newSince`
  (await prisma.trip.findMany({ where: { ...where, deletedAt: null }, select: { ...FIELDS, userId: true, newSince: true }, orderBy: [{ dayOut: 'asc' }, { id: 'asc' }] }))
    .map((t) => ({ id: t.id, userId: t.userId, name: t.name, version: t.version, createdAt: t.createdAt, newSince: Math.max(t.newSince, t.createdAt), plan: planOf(t), tickets: readTickets(t.tickets), stays: readStays(t.stays) }));

const planKey = (days: TripDays, rows: { concertId: number; must: boolean }[]) => [days.out, days.back, ...rows.map((r) => `${r.concertId}${r.must ? '!' : ''}`).sort()].join();

/**
 * Another plan for it → its new version. A concert that is new to the trip becomes Interested, as when it was
 * saved. `changed`: the trip isn't the version this plan was made from any more, another device was
 * faster; nothing is written. The same plan twice is fine: the browser never got the first answer.
 * `tickets`: what is chosen for its ways, all of it; `stays`: what they paid for housing; undefined: as it was.
 */
export const changePlan = (userId: number, id: number, version: number, plan: SavedPlan, tickets?: Ticket[], stays?: PaidStay[]): Promise<number | 'changed' | 'gone'> =>
  retryWrite(async () => {
    const rows = await rowsOf(plan);
    const now = nowSec();
    return prisma.$transaction(async (tx) => {
      const t = await tx.trip.findFirst({ where: { id, userId, deletedAt: null }, select: FIELDS });
      if (!t) return 'gone';
      const samePlan = planKey({ out: t.dayOut, back: t.dayBack }, t.concerts) === planKey(plan.days, rows);
      if (t.version !== version) return samePlan && (!tickets || storeTickets(tickets) === storeTickets(readTickets(t.tickets))) && (!stays || storeStays(stays) === storeStays(readStays(t.stays))) ? t.version : 'changed';
      // Another ticket is no other plan: what is new for it stays new
      const { count } = await tx.trip.updateMany({
        where: { id, userId, deletedAt: null, version },
        data: { dayOut: plan.days.out, dayBack: plan.days.back, version: { increment: 1 }, updatedAt: now, ...(!samePlan && { newSince: now }), ...(tickets && { tickets: storeTickets(tickets) }), ...(stays && { stays: storeStays(stays) }) },
      });
      if (count === 0) return 'changed';
      const old = new Map((await tx.tripConcert.findMany({ where: { tripId: id } })).map((c) => [c.concertId, c]));
      await tx.tripConcert.deleteMany({ where: { tripId: id } });
      // One that stays may have moved a moment ago, and the user is still to be told
      await tx.tripConcert.createMany({ data: rows.map((r) => ({ ...r, ...old.get(r.concertId), must: r.must, tripId: id })) });
      const [ids, before] = [rows.map((r) => r.concertId), Array.from(old.keys())];
      await turnDownIn(tx, id, before.filter((c) => !ids.includes(c)), now);
      await tx.tripTold.deleteMany({ where: { tripId: id, what: { in: ids.map((c) => `${SEEN}${c}`) } } });
      await markInterested(tx, userId, ids.filter((c) => !before.includes(c)), now);
      return version + 1;
    });
  });

const turnDownIn = (tx: Prisma.TransactionClient, tripId: number, concertIds: number[], now: number) =>
  tx.tripTold.createMany({ data: concertIds.map((c) => ({ tripId, what: `${SEEN}${c}`, at: now })), skipDuplicates: true });

/** A concert the user doesn't want in this trip: it isn't new for it any more. false: there is no such trip. */
export const turnDownConcert = (userId: number, id: number, concertId: number): Promise<boolean> =>
  retryWrite(async () => {
    if (!(await prisma.trip.findFirst({ where: { id, userId, deletedAt: null }, select: { id: true } }))) return false;
    await turnDownIn(prisma, id, [concertId], nowSec());
    return true;
  });

/** What they want to be told; what isn't named stays. false: there is no such trip. */
export const changeTells = async (userId: number, id: number, tells: Partial<Tells>): Promise<boolean> => {
  const data = Object.fromEntries(TELLS.flatMap((k) => (tells[k] === undefined ? [] : [[TELL_FIELD[k], tells[k]]])));
  const now = nowSec();
  // What came while they didn't want to know isn't made up for
  return (await retryWrite(() => prisma.trip.updateMany({ where: { id, userId, deletedAt: null }, data: { ...data, updatedAt: now, ...(tells.near && { newSince: now }) } }))).count > 0;
};
/** As sent by the browser; null when it is nothing we take. */
export function parseTells(v: unknown): Partial<Tells> | null {
  if (!v || typeof v !== 'object') return null;
  const said = Object.entries(v);
  return said.length > 0 && said.every(([k, on]) => (TELLS as readonly string[]).includes(k) && typeof on === 'boolean') ? (Object.fromEntries(said) as Partial<Tells>) : null;
}

/** false: there is no such trip. */
export const describeTrip = async (userId: number, id: number, said: { name?: string; notes?: string | null }): Promise<boolean> =>
  (await retryWrite(() => prisma.trip.updateMany({ where: { id, userId, deletedAt: null }, data: { ...said, updatedAt: nowSec() } }))).count > 0;

/** Gone from every page, but for a day restoreTrip() brings it back. The marks of its concerts stay. */
export async function deleteTrip(userId: number, id: number): Promise<boolean> {
  const now = nowSec();
  await retryWrite(() => prisma.trip.deleteMany({ where: { deletedAt: { lt: now - UNDO_S } } }));
  return (await retryWrite(() => prisma.trip.updateMany({ where: { id, userId }, data: { deletedAt: now } }))).count > 0;
}
export const restoreTrip = async (userId: number, id: number): Promise<boolean> =>
  (await retryWrite(() => prisma.trip.updateMany({ where: { id, userId }, data: { deletedAt: null } }))).count > 0;

/** A saved trip as other pages name it. */
export interface TripLink extends TripDays {
  id: number;
  name: string;
}
/** The user's trips with this concert, the next one first. */
export async function tripsWith(userId: number, concertId: number): Promise<TripLink[]> {
  const trips = await prisma.trip.findMany({
    where: { userId, deletedAt: null, concerts: { some: { concertId } } }, select: { id: true, name: true, dayOut: true, dayBack: true }, orderBy: [{ dayOut: 'asc' }, { id: 'asc' }],
  });
  return trips.map(({ dayOut: out, dayBack: back, ...t }) => ({ ...t, out, back }));
}

export interface TripRow extends TripLink {
  /** In the order of the trip, each once in a row. */
  cities: string[];
  concerts: number;
  /** The days with a concert on them. */
  busy: number[];
  /** Null for a trip that is over, and while there is no home city. */
  now: {
    who: string[];
    euros: number;
    /** So many tickets aren't in it: nobody knows their price. */
    unpriced: number;
    /** What has changed since it was saved. */
    news: string[];
    /** The worst it takes at a border; null without a passport, and once it has begun. */
    visa: Pick<Visa, 'state' | 'by'> | null;
  } | null;
}

/** All of them: those to come, the next one first, and those that are over, the last one first. */
export async function listTrips(userId: number, now = nowSec()): Promise<{ coming: TripRow[]; over: TripRow[] }> {
  const today = serverToday(now);
  const trips = await prisma.trip.findMany({
    where: { userId, deletedAt: null }, orderBy: [{ dayOut: 'asc' }, { id: 'asc' }],
    select: { ...FIELDS, concerts: { select: { concertId: true, must: true, concert: { select: { dateStart: true, dateEnd: true, cityMapping: { select: { originalCity: true, cityNormalizedId: true } } } } } } },
  });
  const { departures } = await getHome(userId);
  const rows = await Promise.all(trips.map(async (t): Promise<TripRow> => {
    const days = { out: t.dayOut, back: t.dayBack };
    const row = (shows: { day: number; last: number; city: { key: number; name: string } }[], extra: TripRow['now']): TripRow => ({
      id: t.id, name: t.name, ...days, concerts: shows.length, now: extra,
      cities: citiesOf(shows),
      busy: shows.flatMap(daysOf),
    });
    const plan = planOf(t);
    // As on the trip's own page, so the costs are the same. Nothing is worked out for one that is over.
    const trip = days.back < today ? null : await loadTrip(userId, plan, now);
    if (!trip || 'problem' in trip) {
      const shows = t.concerts.map(({ concert: c }) => ({ day: c.dateStart, last: lastDay(c), city: { key: c.cityMapping.cityNormalizedId, name: c.cityMapping.originalCity } }));
      return row(shows.filter((c) => c.day >= days.out && c.last <= days.back).sort((a, b) => a.day - b.day), null);
    }
    const open = openPlan(plan, trip.concerts, trip.rules, () => [], true);
    const { picks } = open.plan!;
    const news = [
      ...picks.filter((c) => c.delisted).map((c) => `${c.who} is no longer listed, it may be cancelled`),
      ...open.moved.map((c) => `${c.who} is on ${dayText(c.day)} now and no longer fits`),
      ...trip.nowhere.map(nowhereText),
    ];
    const [worst] = visasFor(open.plan!, trip.rules);
    const fare = await readFare(t.id, open.plan!, departures, today);
    const costs = costsOf(open.plan!, { ...trip.rules, fare, tickets: readTickets(t.tickets), stays: readStays(t.stays) });
    return row(picks, { who: picks.map((c) => c.who), euros: costs.total, unpriced: costs.unpriced.length, news, visa: worst ? { state: worst.state, by: worst.by } : null });
  }));
  return { coming: rows.filter((r) => r.back >= today), over: rows.filter((r) => r.back < today).reverse() };
}
