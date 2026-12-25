/**
 * Sends the messages about new concerts (#9) and saved trips (#220) in Telegram. A Notification row with `telegramAt`
 * is one to send; it is put off before each try, so a crash in between sends it twice at worst
 * and never loses it. Server only.
 */
import { NotificationType } from '@prisma/client';
import { serverToday } from '@/lib/concertDates';
import { prisma } from '@/lib/prisma';
import { getNewsRules, messageConcerts } from '@/lib/newsDigest';
import { publicUrl } from '@/lib/publicUrl';
import { sendTelegram, telegramAvailable } from '@/lib/telegram';
import { disconnect } from '@/lib/telegramChat';
import { noticeText, telegramText } from '@/lib/telegramText';

/** After the 1st, 2nd… failed try: 10, 20, 40, 80, 160 minutes. Then it is old news. */
const FIRST_WAIT = 10 * 60;
const MAX_TRIES = 6;

const nowSec = () => Math.floor(Date.now() / 1000);

/** A message that waited longer, say for a bot to be set up, is old news too. */
const MAX_AGE = 24 * 60 * 60;

type Row = { id: number; userId: number; type: NotificationType; message: string; tripId: number | null; concertId: number | null; telegramTries: number; createdAt: number };

const linkTo = (path: string): string | null => {
  const base = publicUrl();
  return base && `${base}${path}`;
};

/** What Telegram shows; null: it is about nothing any more. */
async function textOf(row: Row, now: number): Promise<string | null> {
  if (row.type !== NotificationType.NEW_CONCERTS) {
    const trip = row.tripId && (await prisma.trip.findFirst({ where: { id: row.tripId, userId: row.userId, deletedAt: null, dayBack: { gte: serverToday(now) } }, select: { id: true } }));
    return trip ? noticeText(row.message, linkTo(`/trips/${trip.id}`)) : null;
  }
  const concerts = await messageConcerts(row.userId, row.id);
  // Not one of them is on the user's list any more.
  if (concerts.length === 0) return null;
  return telegramText(concerts, linkTo(row.concertId !== null ? `/?concert=${row.concertId}` : `/?news=${row.id}`));
}

async function send(row: Row, now: number): Promise<void> {
  const done = () => prisma.notification.updateMany({ where: { id: row.id }, data: { telegramAt: null } });
  // It never arrived: the bell shows it then, also to those who switched the bell off.
  const giveUp = () => prisma.notification.updateMany({ where: { id: row.id }, data: { telegramAt: null, inApp: true } });
  if (row.createdAt < now - MAX_AGE) return void (await giveUp());
  const rules = await getNewsRules(row.userId);
  // Switched off since the last try.
  if (!rules.telegram) return void (await (rules.bell ? giveUp() : done()));
  const chat = await prisma.telegramChat.findUnique({ where: { userId: row.userId } });
  if (!chat?.chatId) return void (await giveUp());
  const text = await textOf(row, now);
  if (text === null) return void (await done());
  const sent = await sendTelegram(chat.chatId, text);
  const who = `[telegram] user ${row.userId}`;
  if (sent.kind === 'ok') {
    await done();
    console.log(`${who}: sent message ${row.id}`);
  } else if (sent.kind === 'gone') {
    await disconnect(row.userId, { gone: true });
    console.warn(`${who}: the chat is gone, disconnected: ${sent.detail}`);
  } else if (sent.kind === 'refused' || row.telegramTries + 1 >= MAX_TRIES) {
    await giveUp();
    console.error(`${who}: gave up on message ${row.id}: ${sent.detail}`);
  } else {
    if (sent.afterSeconds) await prisma.notification.updateMany({ where: { id: row.id, telegramAt: { lt: now + sent.afterSeconds } }, data: { telegramAt: now + sent.afterSeconds } });
    console.warn(`${who}: message ${row.id} not sent (try ${row.telegramTries + 1}/${MAX_TRIES}), again later: ${sent.detail}`);
  }
}

/** Send what is due. Never throws: it must not stop the schedule (lib/jobSchedule.ts), which comes every minute. */
export async function sendDue(now: number = nowSec()): Promise<void> {
  try {
    if (!telegramAvailable()) {
      // There was a bot when these were written.
      await prisma.notification.updateMany({ where: { telegramAt: { not: null } }, data: { telegramAt: null, inApp: true } });
      return;
    }
    const due = await prisma.notification.findMany({ where: { telegramAt: { lte: now } }, orderBy: { id: 'asc' } });
    for (const row of due) {
      const wait = FIRST_WAIT * 2 ** row.telegramTries;
      // Mine, unless another pod took it at this moment.
      const { count } = await prisma.notification.updateMany({ where: { id: row.id, telegramAt: row.telegramAt }, data: { telegramAt: now + wait, telegramTries: row.telegramTries + 1 } });
      if (count === 0) continue;
      try {
        await send(row, now);
      } catch (e) {
        console.error(`[telegram] user ${row.userId}: message ${row.id} failed, again later:`, e);
      }
    }
  } catch (e) {
    console.error('[telegram] failed:', e);
  }
}
