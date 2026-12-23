/**
 * Collects the users' plays from Spotify (#165), docs/SPOTIFY.md. It remembers the last 50 only,
 * so they are asked for every half hour. A failure changes nothing but the account's `state`.
 * Server only.
 */
import { format } from 'date-fns';
import { NotificationType, type Prisma, type SpotifyAccount } from '@prisma/client';
import { trimNotifications } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { LASTS, openToken, sealToken, spotifyApp } from './account';
import { recentPlays, refreshTokens, type RecentPlays, type SpotifyAnswer, type SpotifyApp } from './api';

const MINUTE = 60;
const DAY = 86_400;

export const EVERY = 30 * MINUTE;
/** This long without an answer, and the user hears of it: Spotify forgets what isn't collected. */
const SILENCE = DAY;
/** The user hears that the connection ends this long before it does. */
export const REMIND_BEFORE = 7 * DAY;

const nowSec = () => Math.floor(Date.now() / 1000);

/** The row as it was read: not once the user has connected again, disconnected, or somebody else has asked. */
const unchanged = ({ userId, refreshToken, nextAt }: SpotifyAccount) => ({ userId, refreshToken, nextAt });

/** Change the row, if it is still `account`, and tell the user in the same moment. */
async function change(account: SpotifyAccount, data: Prisma.SpotifyAccountUpdateManyMutationInput, message: string | null, now: number): Promise<void> {
  const { userId } = account;
  const done = await retryWrite(() => prisma.$transaction(async (tx) => {
    const { count } = await tx.spotifyAccount.updateMany({ where: unchanged(account), data: { ...data, updatedAt: now } });
    if (count > 0 && message) await tx.notification.create({ data: { userId, type: NotificationType.SPOTIFY, message, createdAt: now } });
    return count > 0;
  }));
  if (done && message) await trimNotifications(userId);
}

/** `account` gets the new refresh token when there is one. */
async function ask(app: SpotifyApp, account: SpotifyAccount): Promise<SpotifyAnswer<RecentPlays>> {
  const refresh = openToken(account.refreshToken);
  if (refresh === null) return { kind: 'ended', detail: "this server can't read the stored login" };
  const tokens = await refreshTokens(app, refresh);
  if (tokens.kind !== 'ok') return tokens;
  if (tokens.value.refresh) {
    // Before anything else can fail: the old one has just stopped working.
    const refreshToken = sealToken(tokens.value.refresh);
    await retryWrite(() => prisma.spotifyAccount.updateMany({ where: { userId: account.userId, refreshToken: account.refreshToken }, data: { refreshToken } }));
    account.refreshToken = refreshToken;
  }
  return recentPlays(tokens.value.access);
}

/** How many plays are new. Null: the user has disconnected or connected again meanwhile, and nothing was stored. */
async function store(account: SpotifyAccount, { plays, full }: RecentPlays, now: number): Promise<number | null> {
  const { userId, refreshToken } = account;
  const newest = (await prisma.spotifyPlay.aggregate({ where: { userId }, _max: { playedAt: true } }))._max.playedAt;
  const oldest = Math.min(...plays.map((p) => p.playedAt));
  const hole = full && newest !== null && oldest > newest;
  return retryWrite(() => prisma.$transaction(async (tx) => {
    const mine = await tx.spotifyAccount.updateMany({
      where: { userId, refreshToken },
      data: { state: 'ok', problem: null, troubleSince: null, told: null, checkedAt: now, updatedAt: now, ...(hole && { gapFrom: account.gapFrom ?? newest, gapTo: oldest }) },
    });
    if (mine.count === 0) return null;
    return (await tx.spotifyPlay.createMany({ data: plays.map((p) => ({ userId, source: 'api', ...p })), skipDuplicates: true })).count;
  }));
}

/** What came of asking for one user: new plays, or why there was no answer. */
export type Collected = { stored: number } | { trouble: string };

/** Ask for one user's plays, if it is time. Null: it isn't, or there is nobody to ask for. */
export async function collectPlays(userId: number, now: number = nowSec()): Promise<Collected | null> {
  const [app, account] = await Promise.all([spotifyApp(), prisma.spotifyAccount.findUnique({ where: { userId } })]);
  if (!app || !account || !account.collectPlays || account.state === 'ended' || account.nextAt > now) return null;
  // Mine, unless another process took it at this moment (two pods during a rollout).
  const { count } = await prisma.spotifyAccount.updateMany({ where: unchanged(account), data: { nextAt: now + EVERY } });
  if (count === 0) return null;
  account.nextAt = now + EVERY;

  const who = `[job=spotify] user ${userId}`;
  const answer = await ask(app, account);
  if (answer.kind === 'ok') {
    const stored = await store(account, answer.value, now);
    if (stored) console.log(`${who}: ${stored} new play(s)`);
    return { stored: stored ?? 0 };
  }
  const { detail } = answer;
  // One timeout among the refusals doesn't make them new.
  const state = answer.kind === 'retry' && account.state === 'refused' ? 'refused' : answer.kind;
  console.warn(`${who}: ${answer.kind === 'retry' ? 'no answer' : answer.kind}: ${detail}`);
  const nextAt = state === 'retry' ? now + Math.max(EVERY, (answer.kind === 'retry' && answer.afterSeconds) || 0) : now + DAY;
  const troubleSince = account.troubleSince ?? now;
  const message =
    account.told === state ? null
    : state === 'ended' ? "Spotify is no longer connected, so what you listen to isn't counted any more. Connect it again in the settings."
    : state === 'refused' ? `Spotify doesn't give out what you listen to any more: ${detail}. The app asks again once a day; the numbers so far stay.`
    : now - troubleSince >= SILENCE ? `Spotify hasn't answered for a day: ${detail}. The app goes on asking, but what you listen to meanwhile may not be counted.`
    : null;
  await change(account, { state, problem: detail.slice(0, 255), nextAt, troubleSince, ...(message && { told: state }) }, message, now);
  return { trouble: detail };
}

/** Tell those whose connection is nearly over, once. */
export async function remindOfEnd(now: number = nowSec()): Promise<void> {
  const due = { remindedAt: null, collectPlays: true, state: { not: 'ended' }, connectedAt: { lte: now - LASTS + REMIND_BEFORE } };
  for (const account of await prisma.spotifyAccount.findMany({ where: due })) {
    const day = format((account.connectedAt + LASTS) * 1000, 'd MMMM yyyy');
    await change(account, { remindedAt: now }, `The connection to Spotify ends on ${day}. Connect it again in the settings before that, and nothing you listen to is missed.`, now);
  }
}

/** When somebody is due next. Null: nobody is. */
export async function nextCollection(): Promise<number | null> {
  if (!(await spotifyApp())) return null;
  const next = await prisma.spotifyAccount.aggregate({ where: { collectPlays: true, state: { not: 'ended' } }, _min: { nextAt: true } });
  return next._min.nextAt;
}
