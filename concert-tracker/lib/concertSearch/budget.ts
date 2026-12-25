/**
 * What the search may spend (#344). A question is written down before it is asked, at the highest price it can have, so
 * also one that is never answered counts. The row of the switch is the lock: of two questions at the same moment, also in two
 * processes, the second one sees the first one's price.
 *
 * Questions at once (#350) don't count against the day's limit: they have one per user, and a share of the month, so the
 * daily round goes on however many new users come. Server only.
 */
import type { Prisma } from '@prisma/client';
import { DAY_SECONDS as DAY, utcDayStart } from '@/lib/concertDates';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { DEAD_AFTER_S, type Allowance } from './due';
import { isOnAtOnce, SEARCH_MODE, searchSettings, type SearchSettings } from './settings';

type Tx = Prisma.TransactionClient;
/** 'the rest is booked': by questions under way. Most of it comes back when they are answered. */
export type NoMoney = 'off' | 'the month is used up' | 'the share for questions at once is used up' | 'the rest is booked' | 'the day is used up' | 'the user has had theirs';

/** Of the month's money, for questions at once. */
const AT_ONCE_SHARE = 0.7;
/** So long a user is new, also when they are through with the setup. */
const NEW_USER = 2 * DAY;

/** The first second of the calendar month (UTC), or of one after it. */
export function monthStart(now: number, ahead = 0): number {
  const at = new Date(now * 1000);
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + ahead, 1) / 1000;
}

export async function spentSince(from: number, db: Tx = prisma): Promise<number> {
  return (await db.searchAnswer.aggregate({ where: { askedAt: { gte: from } }, _sum: { price: true } }))._sum.price ?? 0;
}

/** Why the month has no money for a question of this price, or null. */
export async function noMoneyFor(price: number, now: number, atOnce: boolean, { month }: Pick<SearchSettings, 'month'>, db: Tx = prisma): Promise<NoMoney | null> {
  const from = monthStart(now);
  const [all, open] = await Promise.all([{ askedAt: { gte: from } }, { askedAt: { gte: Math.max(from, now - DEAD_AFTER_S) }, state: 'ASKED' as const }]
    .map((where) => db.searchAnswer.groupBy({ by: ['atOnce'], where, _sum: { price: true } })));
  const sum = (rows: typeof all) => rows.reduce((total, r) => total + (r._sum.price ?? 0), 0);
  const [share, shareAll, shareOpen] = [month * AT_ONCE_SHARE, all.filter((r) => r.atOnce), open.filter((r) => r.atOnce)];
  if (sum(all) - sum(open) + price > month) return 'the month is used up';
  if (atOnce && sum(shareAll) - sum(shareOpen) + price > share) return 'the share for questions at once is used up';
  return sum(all) + price > month || (atOnce && sum(shareAll) + price > share) ? 'the rest is booked' : null;
}

/** What each of these users may still bring at once. Questions that nobody took (busy, a wrong key) were for nothing, and don't count. */
export async function allowanceOf(userIds: number[], now: number, { atOnce, atOnceNewUser }: Pick<SearchSettings, 'atOnce' | 'atOnceNewUser'>, db: Tx = prisma): Promise<Map<number, Allowance>> {
  const theirs = { userId: { in: userIds }, atOnce: true, price: { gt: 0 } };
  const [ever, today, users] = await Promise.all([
    db.searchAnswer.groupBy({ by: ['userId'], where: theirs, _count: { _all: true } }),
    db.searchAnswer.groupBy({ by: ['userId'], where: { ...theirs, askedAt: { gt: now - DAY } }, _count: { _all: true } }),
    db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, createdAt: true, settings: { where: { key: 'SETUP' }, select: { createdAt: true } } } }),
  ]);
  const count = (rows: typeof ever, id: number) => rows.find((r) => r.userId === id)?._count._all ?? 0;
  return new Map(users.map(({ id, createdAt, settings }) => {
    // In their first setup, however long that takes (lib/setup.ts), or just through with it
    const isNew = createdAt > now - NEW_USER || settings.some((s) => s.createdAt === createdAt);
    return [id, { today: count(today, id), left: Math.max(0, atOnce - count(today, id), isNew ? atOnceNewUser - count(ever, id) : 0) }];
  }));
}

/** `write` stores the question, in the same transaction. Null of it: somebody else has asked. `forUser`: at once, for this user. */
export function book<T>(price: number, now: number, write: (tx: Tx) => Promise<T>, forUser?: number): Promise<T | NoMoney> {
  return retryWrite(() => prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM Setting WHERE \`key\` = ${SEARCH_MODE} FOR UPDATE`;
    const settings = await searchSettings(tx);
    // The run may have begun before an admin changed it
    if (settings.mode === 'off' || settings.key === null || (forUser !== undefined && !isOnAtOnce(settings))) return 'off';
    if (forUser !== undefined && !(await allowanceOf([forUser], now, settings, tx)).get(forUser)?.left) return 'the user has had theirs';
    const noMoney = await noMoneyFor(price, now, forUser !== undefined, settings, tx);
    if (noMoney && noMoney !== 'the rest is booked') return noMoney;
    if (forUser === undefined && await tx.searchAnswer.count({ where: { askedAt: { gte: utcDayStart(now) }, atOnce: false } }) >= settings.perDay) return 'the day is used up';
    return noMoney ?? write(tx);
  }));
}
