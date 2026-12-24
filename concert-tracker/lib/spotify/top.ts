/**
 * Whom a user listens to most, as Spotify itself says (#243): its lists of the last 4 weeks, half year
 * and year, once a day. The hints (lib/hints.ts) need them until enough plays are collected.
 * Not worth a word when it fails: what is stored stays, and it is asked again. Server only.
 */
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { spotifyApp } from './account';
import { topArtists } from './api';
import { asUser } from './token';

const HOUR = 3600;
const DAY = 86_400;
/** Places up to this one are from the longer lists. Whom only the 4 weeks know comes after them: that may be a single play. */
export const LONGER = 200;
/**
 * Spotify's names for them, how many pages of 50 count, and after which place (#249). Somebody who
 * follows many artists follows all of the first 50 already.
 */
const LISTS = [['medium_term', 4, 0], ['long_term', 4, 0], ['short_term', 1, LONGER]] as const;

const nowSec = () => Math.floor(Date.now() / 1000);

/** Read them, if it is time and the user lets the app see what they listen to. */
export async function readTop(userId: number, now: number = nowSec()): Promise<void> {
  const [app, account] = await Promise.all([spotifyApp(), prisma.spotifyAccount.findUnique({ where: { userId } })]);
  // One in trouble is asked for the plays first (collect.ts): that says when it is over.
  if (!app || !account?.collectPlays || account.state !== 'ok' || (account.topNextAt ?? 0) > now) return;
  const mine = { userId, connectedAt: account.connectedAt };
  // Mine, unless another process took it at this moment.
  const { count } = await prisma.spotifyAccount.updateMany({ where: { ...mine, topNextAt: account.topNextAt }, data: { topNextAt: now + DAY } });
  if (count === 0) return;

  const top = new Map<string, { name: string; place: number }>();
  for (const [range, pages, after] of LISTS) {
    let offset: number | null = 0;
    for (let page = 0; page < pages && offset !== null; page++) {
      const from: number = offset;
      const answer = await asUser(userId, (access) => topArtists(access, range, from), now);
      if (answer.kind !== 'ok') {
        console.warn(`[job=spotify] user ${userId}: top artists: ${answer.detail}`);
        if (answer.kind === 'retry') await prisma.spotifyAccount.updateMany({ where: mine, data: { topNextAt: now + Math.max(HOUR, answer.afterSeconds ?? 0) } });
        return;
      }
      for (const [i, { id, name }] of answer.value.items.entries()) top.set(id, { name, place: Math.min(after + from + i + 1, top.get(id)?.place ?? Infinity) });
      offset = answer.value.next === null ? null : Number(answer.value.next);
    }
  }
  await retryWrite(() => prisma.$transaction(async (tx) => {
    // Not once the user has disconnected, or connected another account.
    const still = await tx.$queryRaw<unknown[]>`SELECT userId FROM SpotifyAccount WHERE userId = ${userId} AND connectedAt = ${account.connectedAt} FOR UPDATE`;
    if (still.length === 0) return;
    await tx.spotifyTop.deleteMany({ where: { userId } });
    await tx.spotifyTop.createMany({ data: [...top].map(([spotifyId, artist]) => ({ userId, spotifyId, ...artist })) });
  }));
}
