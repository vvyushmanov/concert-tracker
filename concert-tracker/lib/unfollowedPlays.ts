/**
 * Last.fm's old play counts outlive the follow they are stored on (#279): nobody can be asked for them
 * again (#77). Unfollowing puts them aside, following again takes them back, whichever way.
 *
 * Not what Spotify adds to them (lib/spotify/count.ts): that is counted anew from the stored plays.
 *
 * Both run in the transaction that changes the follow. Server only.
 */
import type { Prisma, UserArtist } from '@prisma/client';

/** Before a follow is deleted. */
export async function keepPlays(tx: Prisma.TransactionClient, { userId, artistId, playcount, playcount12month, playcountAt, updatedAt }: UserArtist): Promise<void> {
  if (playcount <= 0 && playcount12month <= 0) return;
  // Without a time they are as old as their row at most (count.ts), and that row goes
  const numbers = { playcount, playcount12month, playcountAt: playcountAt ?? updatedAt };
  await tx.unfollowedPlays.upsert({ where: { userId_artistId: { userId, artistId } }, update: numbers, create: { userId, artistId, ...numbers } });
}

/** After these artists were followed. The caller has Spotify's plays counted (recountPlays), as after any follow. */
export async function takeBackPlays(tx: Prisma.TransactionClient, userId: number, artistIds: number[]): Promise<void> {
  const where = { userId, artistId: { in: artistIds } };
  const kept = await tx.unfollowedPlays.findMany({ where });
  if (kept.length === 0) return;
  for (const { artistId, playcount, playcount12month, playcountAt } of kept) {
    await tx.userArtist.update({ where: { userId_artistId: { userId, artistId } }, data: { playcount, playcount12month, playcountAt } });
  }
  await tx.unfollowedPlays.deleteMany({ where });
}
