/**
 * Sends the messages about new concerts in Telegram (#9). A Notification row with `telegramAt`
 * is one to send; it is put off before each try, so a crash in between sends it twice at worst
 * and never loses it. Server only.
 */
import { prisma } from '@/lib/prisma';
import { getNewsRules, messageConcerts } from '@/lib/newsDigest';
import { sendTelegram, telegramAvailable } from '@/lib/telegram';
import { disconnect } from '@/lib/telegramChat';
import { telegramText } from '@/lib/telegramText';

/** After the 1st, 2nd… failed try: 10, 20, 40, 80, 160 minutes. Then it is old news. */
const FIRST_WAIT = 10 * 60;
const MAX_TRIES = 6;

const nowSec = () => Math.floor(Date.now() / 1000);

/** A message that waited longer, say for a bot to be set up, is old news too. */
const MAX_AGE = 24 * 60 * 60;

/** The app's address as its users type it: a message has no page it could be relative to. */
function publicUrl(): string | null {
  const url = process.env.PUBLIC_URL?.trim().replace(/\/+$/, '');
  return url && /^https?:\/\//.test(url) ? url : null;
}

type Row = { id: number; userId: number; concertId: number | null; telegramTries: number; createdAt: number };

async function send(row: Row, now: number): Promise<void> {
  const done = () => prisma.notification.updateMany({ where: { id: row.id }, data: { telegramAt: null } });
  // It never arrived: the bell shows it then, also to those who switched the bell off.
  const giveUp = () => prisma.notification.updateMany({ where: { id: row.id }, data: { telegramAt: null, inApp: true } });
  if (row.createdAt < now - MAX_AGE) return void (await giveUp());
  const chat = await prisma.telegramChat.findUnique({ where: { userId: row.userId } });
  const concerts = chat?.chatId ? await messageConcerts(row.userId, row.id) : [];
  const rules = await getNewsRules(row.userId);
  // Switched off since the last try.
  if (!rules.telegram) return void (await (rules.bell ? giveUp() : done()));
  // Disconnected meanwhile, or not one of them is on the user's list any more.
  if (!chat?.chatId || concerts.length === 0) return void (await done());
  const base = publicUrl();
  const path = row.concertId !== null ? `/?concert=${row.concertId}` : `/?news=${row.id}`;
  const sent = await sendTelegram(chat.chatId, telegramText(concerts, base && `${base}${path}`));
  const who = `[telegram] user ${row.userId}`;
  if (sent.kind === 'ok') {
    await done();
    console.log(`${who}: sent message ${row.id} about ${concerts.length} concert(s)`);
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

/** Send what is due. When the next try is due; null: nothing waits. Never throws: it must not stop the worker. */
export async function sendDue(now: number = nowSec()): Promise<number | null> {
  try {
    if (!telegramAvailable()) {
      // There was a bot when these were written.
      await prisma.notification.updateMany({ where: { telegramAt: { not: null } }, data: { telegramAt: null, inApp: true } });
      return null;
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
    const next = await prisma.notification.findFirst({ where: { telegramAt: { not: null } }, orderBy: { telegramAt: 'asc' }, select: { telegramAt: true } });
    return next?.telegramAt ?? null;
  } catch (e) {
    console.error('[telegram] failed:', e);
    return now + FIRST_WAIT;
  }
}
