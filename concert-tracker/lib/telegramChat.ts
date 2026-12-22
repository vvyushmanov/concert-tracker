/**
 * Connecting a user to the Telegram bot (#9). The settings page shows a link with a one-time
 * code (https://t.me/<bot>?start=<code>); opening it and pressing Start sends the code to the
 * bot, and that chat is the user's from then on. While the page waits it asks us, and we ask
 * Telegram: no webhook, no loop in the background. Server only.
 */
import { createHash, randomBytes } from 'crypto';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { botName, callTelegram, sendTelegram, telegramAvailable } from '@/lib/telegram';
import { changeNewsRules } from '@/lib/newsDigest';

export const CODE_SECONDS = 10 * 60;
/** Telegram forgets unread messages after a day. */
const KEPT_SECONDS = 24 * 60 * 60;

export interface TelegramState {
  /** This server has a bot. */
  available: boolean;
  /** The name of the connected account; null: none. */
  connected: string | null;
  /** The user has a link they didn't use yet. */
  waiting: boolean;
}

const nowSec = () => Math.floor(Date.now() / 1000);
const hash = (code: string) => createHash('sha256').update(code).digest('hex');

export async function getTelegramState(userId: number, now: number = nowSec()): Promise<TelegramState> {
  const row = await prisma.telegramChat.findUnique({ where: { userId } });
  return {
    available: telegramAvailable(),
    connected: row?.chatId ? row.name ?? 'Telegram' : null,
    waiting: !!row?.codeHash && (row.codeUntil ?? 0) >= now,
  };
}

/** A new link, instead of any before it. Null: the bot doesn't answer. */
export async function startConnecting(userId: number, now: number = nowSec()): Promise<{ url: string } | null> {
  const bot = await botName();
  if (!bot) return null;
  const code = randomBytes(24).toString('base64url');
  const data = { codeHash: hash(code), codeUntil: now + CODE_SECONDS, updatedAt: now };
  await retryWrite(() => prisma.telegramChat.upsert({ where: { userId }, update: data, create: { userId, createdAt: now, ...data } }));
  return { url: `https://t.me/${bot}?start=${code}` };
}

interface Update {
  update_id: number;
  message?: { date: number; text?: string; chat: { id: number; type: string; username?: string; first_name?: string; last_name?: string } };
}

/** One message to the bot. Only `/start <code>` in a private chat means something. */
async function take({ message }: Update): Promise<void> {
  const code = message?.chat.type === 'private' ? /^\/start (\S{1,64})$/.exec(message.text ?? '')?.[1] : undefined;
  if (!message || !code) return;
  const chatId = String(message.chat.id);
  const row = await prisma.telegramChat.findUnique({ where: { codeHash: hash(code) }, include: { user: { select: { username: true } } } });
  // As of when they pressed Start, not of when we got to read it.
  if (!row || (row.codeUntil ?? 0) < message.date) return;
  const { username, first_name, last_name } = message.chat;
  const name = (username ? `@${username}` : [first_name, last_name].filter(Boolean).join(' ')).slice(0, 100) || null;
  await changeNewsRules(row.userId, { telegram: true }, async (tx) => {
    await tx.telegramChat.update({ where: { userId: row.userId }, data: { chatId, name, codeHash: null, codeUntil: null, updatedAt: nowSec() } });
  });
  console.log(`[telegram] user ${row.userId}: connected`);
  const hello = await sendTelegram(chatId, 'Connected. New concerts will come here after each search for them. What you hear about is up to your settings in Concert Tracker.');
  if (hello.kind !== 'ok') console.warn(`[telegram] user ${row.userId}: no hello: ${hello.detail}`);
}

const g = globalThis as unknown as { __telegramReading?: Promise<void> | null };

/**
 * Read what was sent to the bot. One reader at a time: Telegram refuses a second one, and what
 * one of them confirms is gone for the other. So it takes everybody's codes, not just the asking user's.
 */
export function readMessages(): Promise<void> {
  return (g.__telegramReading ??= readAll().finally(() => {
    g.__telegramReading = null;
  }));
}

async function readAll(): Promise<void> {
  let offset: number | undefined;
  // Each request confirms those before it; the last one, which brings none, confirms the rest.
  for (let i = 0; i < 20; i++) {
    const got = await callTelegram<Update[]>('getUpdates', { offset, timeout: 0, allowed_updates: ['message'] });
    if (got.kind !== 'ok') return console.warn(`[telegram] couldn't read messages: ${got.detail}`);
    if (got.value.length === 0) return;
    for (const update of got.value) await take(update);
    offset = got.value[got.value.length - 1].update_id + 1;
  }
}

/**
 * The state for the settings page, after a look for the user's code. Also for one that is over by
 * now: on a phone the page sleeps while they are in Telegram, and they may have pressed Start in time.
 */
export async function lookForChat(userId: number, now: number = nowSec()): Promise<TelegramState> {
  const row = await prisma.telegramChat.findUnique({ where: { userId } });
  if (telegramAvailable() && row?.codeHash && (row.codeUntil ?? 0) > now - KEPT_SECONDS) await readMessages();
  return getTelegramState(userId, now);
}

/**
 * By the user: what was still to be sent there is dropped. `gone`: they blocked the bot, or it is
 * another one now. Then nobody told us to be silent: the bell takes over, with what was waiting.
 */
export async function disconnect(userId: number, { gone = false } = {}): Promise<void> {
  await changeNewsRules(userId, { telegram: false, ...(gone && { bell: true }) }, async (tx) => {
    await tx.telegramChat.deleteMany({ where: { userId } });
    await tx.notification.updateMany({ where: { userId, telegramAt: { not: null } }, data: { telegramAt: null, ...(gone && { inApp: true }) } });
  });
}
