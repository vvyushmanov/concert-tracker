/** The good weeks a user sees (weeks.ts), and those they have turned down (#218). Server only. */
import { DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { planHref } from './address';
import { costsOf } from './costs';
import { loadTrip } from './load';
import { daysOf, visasFor, type TripDays } from './rules';
import type { Visa } from './visas';
import { citiesOf } from './view';
import { AHEAD_DAYS, goodWeeks, turnedDownWith } from './weeks';

export interface GoodWeek extends TripDays {
  href: string;
  cities: string[];
  who: string[];
  /** The days with a concert on them. */
  busy: number[];
  euros: number;
  /** So many tickets aren't in it: nobody knows their price. */
  unpriced: number;
  /** The worst it takes at a border; null without a passport. */
  visa: Pick<Visa, 'state' | 'by'> | null;
  /** The user's concerts on these days: what they turn down, if they do. */
  known: number[];
}

/** Later than any concert that is announced. */
const FAR_DAYS = 3 * 365;

/** The best for its money first; null without a home city. `easy`: only where it takes no new visa. Worked out each time: a list of 1,000 concerts takes no longer than the concerts page. */
export async function getGoodWeeks(userId: number, now = Math.floor(Date.now() / 1000), easy = false): Promise<GoodWeek[] | null> {
  const today = serverToday(now);
  const [trip, saved, known] = await Promise.all([
    loadTrip(userId, { must: [], length: null, days: { out: today + AHEAD_DAYS * DAY, back: today + FAR_DAYS * DAY }, picks: [] }, now),
    prisma.trip.findMany({ where: { userId, deletedAt: null, dayBack: { gte: today } }, select: { dayOut: true, dayBack: true } }),
    turnedDown(userId, today),
  ]);
  if ('problem' in trip) return null;
  const weeks = goodWeeks(trip.concerts, trip.rules, saved.map((t) => ({ out: t.dayOut, back: t.dayBack })), known, easy);
  return weeks.map((plan) => {
    const { out, back, picks } = plan;
    const [worst] = visasFor(plan, trip.rules);
    const costs = costsOf(plan, trip.rules);
    return {
      out, back,
      href: planHref({ must: [], length: null, days: { out, back }, picks: picks.map((c) => c.id) }),
      cities: citiesOf(picks), who: picks.map((c) => c.who), busy: picks.flatMap(daysOf),
      euros: costs.total, unpriced: costs.unpriced.length, visa: worst ? { state: worst.state, by: worst.by } : null,
      known: turnedDownWith(plan, weeks, trip.concerts, trip.rules, easy).map((c) => c.id),
    };
  });
}

/** The concerts of the weeks the user has turned down, also under the ids they got when two were merged. */
async function turnedDown(userId: number, today: number): Promise<Set<number>> {
  const weeks = await prisma.turnedDownWeek.findMany({ where: { userId, dayBack: { gte: today } }, select: { concertIds: true } });
  const ids = weeks.flatMap((w) => JSON.parse(w.concertIds) as number[]);
  const merged = await prisma.concertAlias.findMany({ where: { oldId: { in: ids } }, select: { concertId: true } });
  return new Set([...ids, ...merged.map((a) => a.concertId)]);
}

/** More than anybody has in nine days. */
const MAX_KNOWN = 1000;
/** As sent by the browser; null when it is no such week. */
export function parseTurnedDown(v: unknown): { back: number; known: number[] } | null {
  const { back, known } = (v ?? {}) as Record<string, unknown>;
  if (!Number.isInteger(back) || Math.abs(back as number) >= 2 ** 31 || !Array.isArray(known) || known.length === 0 || known.length > MAX_KNOWN) return null;
  return known.every((id) => Number.isInteger(id) && id > 0 && id < 2 ** 31) ? { back: back as number, known } : null;
}

/** → its id, to take it back. Once more is the same as once: the first answer may have been lost, or they press it in two tabs. */
export function turnDown(userId: number, { back, known }: { back: number; known: number[] }, now = Math.floor(Date.now() / 1000)): Promise<number> {
  const week = { userId, dayBack: back, concertIds: JSON.stringify([...known].sort((a, b) => a - b)) };
  return retryWrite(() => prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`; // one at a time, or both store it
    await tx.turnedDownWeek.deleteMany({ where: { userId, dayBack: { lt: serverToday(now) } } });
    const select = { id: true };
    return (await tx.turnedDownWeek.findFirst({ where: week, select }) ?? await tx.turnedDownWeek.create({ data: { ...week, createdAt: now }, select })).id;
  }));
}
export async function takeBack(userId: number, id: number): Promise<void> {
  await retryWrite(() => prisma.turnedDownWeek.deleteMany({ where: { id, userId } }));
}
