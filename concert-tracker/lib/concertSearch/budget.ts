/**
 * What the search may spend (#344). A question is written down before it is asked, at the highest price it can have, so
 * also one that is never answered counts. The row of the switch is the lock: of two questions at the same moment, also in two
 * processes, the second one sees the first one's price. Server only.
 */
import type { Prisma } from '@prisma/client';
import { utcDayStart } from '@/lib/concertDates';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { SEARCH_MODE, searchSettings } from './settings';

type Tx = Prisma.TransactionClient;
export type NoMoney = 'off' | 'the month is used up' | 'the day is used up';

/** The first second of the calendar month (UTC). */
export function monthStart(now: number): number {
  const at = new Date(now * 1000);
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1) / 1000;
}

export async function spentSince(from: number, db: Tx = prisma): Promise<number> {
  return (await db.searchAnswer.aggregate({ where: { askedAt: { gte: from } }, _sum: { price: true } }))._sum.price ?? 0;
}

/** `write` stores the question, in the same transaction. Null of it: somebody else has asked. */
export function book<T>(price: number, now: number, write: (tx: Tx) => Promise<T>): Promise<T | NoMoney> {
  return retryWrite(() => prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM Setting WHERE \`key\` = ${SEARCH_MODE} FOR UPDATE`;
    const { mode, month, perDay } = await searchSettings(tx);
    if (mode === 'off') return 'off';
    if (await spentSince(monthStart(now), tx) + price > month) return 'the month is used up';
    if (await tx.searchAnswer.count({ where: { askedAt: { gte: utcDayStart(now) } } }) >= perDay) return 'the day is used up';
    return write(tx);
  }));
}
