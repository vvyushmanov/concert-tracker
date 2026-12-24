/** The trips a user has saved (#217). Every question names its user: nobody else gets an answer. Server only. */
import { lastDay, serverToday } from '@/lib/concertDates';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import type { Prisma } from '@prisma/client';
import { openPlan, readAddress, type Address } from './address';
import { costsOf } from './costs';
import { currentIds, loadTrip } from './load';
import { daysOf, visasFor, type TripDays } from './rules';
import { citiesOf, dayText, nowhereText } from './view';
import type { Visa } from './visas';

/** What the user made of a trip: always with days. */
export type SavedPlan = Address & { days: TripDays };

export interface SavedTrip {
  id: number;
  name: string;
  notes: string | null;
  plan: SavedPlan;
  /** Of the plan: a change says which one it was made to. */
  version: number;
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

/** Its concerts as they are stored: by today's ids, without those nobody knows. */
async function rowsOf({ must, picks }: SavedPlan): Promise<{ concertId: number; must: boolean }[]> {
  const [ids, musts] = await Promise.all([currentIds(picks), currentIds(must)]);
  const known = await prisma.concert.findMany({ where: { id: { in: ids } }, select: { id: true } });
  return known.map(({ id }) => ({ concertId: id, must: musts.includes(id) }));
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

/** → its id, and how many of its concerts had no mark and are Interested now; null when none of them is left. */
export const saveTrip = (userId: number, name: string, plan: SavedPlan): Promise<{ id: number; marked: number } | null> =>
  retryWrite(async () => {
    const rows = await rowsOf(plan);
    if (rows.length === 0) return null;
    const now = nowSec();
    return prisma.$transaction(async (tx) => {
      const { id } = await tx.trip.create({
        data: { userId, name, dayOut: plan.days.out, dayBack: plan.days.back, createdAt: now, updatedAt: now, concerts: { create: rows } }, select: { id: true },
      });
      return { id, marked: await markInterested(tx, userId, rows.map((r) => r.concertId), now) };
    });
  });

const FIELDS = { id: true, name: true, notes: true, dayOut: true, dayBack: true, version: true, concerts: { select: { concertId: true, must: true } } } as const;
const planOf = (t: { dayOut: number; dayBack: number; concerts: { concertId: number; must: boolean }[] }): SavedPlan => ({
  must: t.concerts.filter((c) => c.must).map((c) => c.concertId), length: null, days: { out: t.dayOut, back: t.dayBack }, picks: t.concerts.map((c) => c.concertId),
});

export async function getTrip(userId: number, id: number): Promise<SavedTrip | null> {
  const t = await prisma.trip.findFirst({ where: { id, userId, deletedAt: null }, select: FIELDS });
  return t && { id: t.id, name: t.name, notes: t.notes, plan: planOf(t), version: t.version };
}

const planKey = (days: TripDays, rows: { concertId: number; must: boolean }[]) => [days.out, days.back, ...rows.map((r) => `${r.concertId}${r.must ? '!' : ''}`).sort()].join();

/**
 * Another plan for it → its new version. A concert that is new to the trip becomes Interested, as when it was
 * saved. `changed`: the trip isn't the version this plan was made from any more, another device was
 * faster; nothing is written. The same plan twice is fine: the browser never got the first answer.
 */
export const changePlan = (userId: number, id: number, version: number, plan: SavedPlan): Promise<number | 'changed' | 'gone'> =>
  retryWrite(async () => {
    const rows = await rowsOf(plan);
    const now = nowSec();
    return prisma.$transaction(async (tx) => {
      const { count } = await tx.trip.updateMany({
        where: { id, userId, deletedAt: null, version }, data: { dayOut: plan.days.out, dayBack: plan.days.back, version: { increment: 1 }, updatedAt: now },
      });
      if (count === 0) {
        const t = await tx.trip.findFirst({ where: { id, userId, deletedAt: null }, select: FIELDS });
        return !t ? 'gone' : planKey({ out: t.dayOut, back: t.dayBack }, t.concerts) === planKey(plan.days, rows) ? t.version : 'changed';
      }
      const before = new Set((await tx.tripConcert.findMany({ where: { tripId: id }, select: { concertId: true } })).map((c) => c.concertId));
      await tx.tripConcert.deleteMany({ where: { tripId: id } });
      await tx.tripConcert.createMany({ data: rows.map((r) => ({ tripId: id, ...r })) });
      await markInterested(tx, userId, rows.map((r) => r.concertId).filter((c) => !before.has(c)), now);
      return version + 1;
    });
  });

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
    return row(picks, { who: picks.map((c) => c.who), euros: costsOf(open.plan!, trip.rules).total, news, visa: worst ? { state: worst.state, by: worst.by } : null });
  }));
  return { coming: rows.filter((r) => r.back >= today), over: rows.filter((r) => r.back < today).reverse() };
}
