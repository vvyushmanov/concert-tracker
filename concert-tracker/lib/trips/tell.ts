/** Telling a user about one of their trips (#220): under the bell, and in Telegram for those who chose that. Server only. */
import { NotificationType, Prisma } from '@prisma/client';
import { getNewsRules } from '@/lib/newsDigest';
import { telegramAvailable } from '@/lib/telegram';

/** What a user can switch off for a trip. */
export const TELLS = ['visa', 'gone', 'near', 'price'] as const;
export type Tell = (typeof TELLS)[number];
export type Tells = Record<Tell, boolean>;
export const TELL_FIELD = { visa: 'remindVisa', gone: 'remindGone', near: 'remindNear', price: 'remindPrice' } as const satisfies Record<Tell, string>;

/** `telegramAt` of a new message: lib/telegramOutbox.ts sends it. */
export const telegramAt = async (userId: number, now: number): Promise<number | null> => ((await getNewsRules(userId)).telegram && telegramAvailable() ? now : null);

/**
 * First thing in the transaction that writes a message: nobody changes the trip until it is through, not the user
 * nor another process that is about to tell the same. False: it is deleted, over, was changed since `version`, or
 * the user doesn't want to know.
 */
export async function holdTrip(tx: Prisma.TransactionClient, trip: { id: number; version: number }, tell: Tell, today: number): Promise<boolean> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT id FROM Trip WHERE id = ${trip.id} AND version = ${trip.version} AND deletedAt IS NULL AND dayBack >= ${today} AND ${Prisma.raw(TELL_FIELD[tell])} FOR UPDATE`;
  return rows.length > 0;
}

export const tell = (tx: Prisma.TransactionClient, userId: number, tripId: number, message: string, now: number, telegramAt: number | null, fromUserId?: number) =>
  tx.notification.create({ data: { userId, tripId, fromUserId, type: NotificationType.TRIP, message, createdAt: now, telegramAt } });
