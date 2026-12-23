/**
 * The user's own history file (#180), docs/SPOTIFY.md: stored part by part, in order of time. For the
 * time a part covers, what was collected from the API is replaced: both have the same plays, but not
 * with the same second, so they can't be told apart one by one. Server only.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { songArtists } from './api';
import { recountPlays } from './count';
import type { Part } from './historyFile';
import { asUser } from './token';

export const MOST_PLAYS = 10_000;
/** At the ends of what the file covers, the same play may be this far off: one has when it began, the other when it ended. */
const APART = 15 * 60;
/** Songs asked about in one request, and requests in one go. */
const SONGS = 50;
const MOST_REQUESTS = 40;

type Tx = Prisma.TransactionClient;

/** Collected plays which the file has too go. How many. */
export async function dropCollected(tx: Tx, userId: number): Promise<number> {
  return tx.$executeRaw`
    DELETE p FROM SpotifyPlay p
    JOIN SpotifyFileRange r ON r.userId = p.userId AND p.playedAt BETWEEN r.fromAt - ${APART} AND r.toAt + ${APART}
    LEFT JOIN SpotifyPlay f ON f.userId = p.userId AND f.source = 'file' AND f.trackId = p.trackId
                           AND f.playedAt BETWEEN p.playedAt - ${APART} AND p.playedAt + ${APART}
    WHERE p.userId = ${userId} AND p.source = 'api' AND (p.playedAt BETWEEN r.fromAt AND r.toAt OR f.userId IS NOT NULL)`;
}

/** Store one part. The same one twice changes nothing. */
export async function storePart(userId: number, { from, to, artists, plays }: Part): Promise<void> {
  await retryWrite(() => prisma.$transaction(async (tx) => {
    // One row for one stretch without a hole
    const touching = await tx.spotifyFileRange.findMany({ where: { userId, fromAt: { lte: to }, toAt: { gte: from } } });
    await tx.spotifyFileRange.deleteMany({ where: { userId, fromAt: { in: touching.map((r) => r.fromAt) } } });
    const fromAt = Math.min(from, ...touching.map((r) => r.fromAt));
    const toAt = Math.max(to, ...touching.map((r) => r.toAt));
    await tx.spotifyFileRange.create({ data: { userId, fromAt, toAt } });
    await dropCollected(tx, userId); // before: one with the very same second would keep the file's out
    for (let i = 0; i < plays.length; i += 1000) {
      const rows = plays.slice(i, i + 1000).map(([playedAt, artist, trackId]) => ({ userId, playedAt, trackId, artistName: artists[artist], source: 'file' }));
      await tx.spotifyPlay.createMany({ data: rows, skipDuplicates: true });
    }
    await dropCollected(tx, userId); // and now those just outside, which it takes the file's plays to know
    // What was missed between two looks is there now
    await tx.spotifyAccount.updateMany({ where: { userId, gapFrom: { gte: fromAt }, gapTo: { lte: toAt + APART } }, data: { gapFrom: null, gapTo: null } });
  }, { timeout: 30_000 }));
}

/**
 * After the last part. The file names the artist of the album, which for a compilation is nobody:
 * then the artist of the song, from the plays the API gave or by asking for the song.
 */
export async function finishHistory(userId: number): Promise<void> {
  const nobody = { userId, artistName: 'Various Artists' };
  const songs = (await prisma.spotifyPlay.groupBy({ by: ['trackId'], where: { ...nobody, trackId: { not: 'local' } } })).map((s) => s.trackId);
  const rename = (trackId: string, artistName: string, artistId: string | null) =>
    retryWrite(() => prisma.spotifyPlay.updateMany({ where: { ...nobody, trackId }, data: { artistName, artistId } }));
  const known = new Set<string>();
  for (const play of await prisma.spotifyPlay.findMany({ where: { trackId: { in: songs }, source: 'api' }, distinct: ['trackId'] })) {
    known.add(play.trackId);
    await rename(play.trackId, play.artistName, play.artistId);
  }
  const left = songs.filter((id) => !known.has(id));
  for (let i = 0; i < Math.min(left.length, SONGS * MOST_REQUESTS); i += SONGS) {
    const answer = await asUser(userId, (access) => songArtists(access, left.slice(i, i + SONGS)));
    if (answer.kind !== 'ok') {
      // Without a connection too. They stay as they are, and the next file tries again.
      console.warn(`[job=spotify] user ${userId}: ${left.length - i} song(s) of compilations without their artist: ${answer.detail}`);
      break;
    }
    for (const [trackId, artist] of answer.value) await rename(trackId, artist.name, artist.id);
  }
  await recountPlays(userId);
}
