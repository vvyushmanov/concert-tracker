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

/** The artist of an album with songs of many. */
const NOBODY = 'Various Artists';

type Tx = Prisma.TransactionClient;

/** Collected plays which the file has too go: all in the time it covers, and just outside those of the same song. How many. */
export async function dropCollected(tx: Tx, userId: number, ranges?: { fromAt: number; toAt: number }[]): Promise<number> {
  let gone = 0;
  for (const { fromAt, toAt } of ranges ?? await tx.spotifyFileRange.findMany({ where: { userId } })) {
    gone += (await tx.spotifyPlay.deleteMany({ where: { userId, source: 'api', playedAt: { gte: fromAt, lte: toAt } } })).count;
    // Compared at the ends only: with years of plays on one side and months on the other it would take minutes
    for (const [from, to] of [[fromAt - APART, fromAt], [toAt, toAt + APART]]) {
      gone += await tx.$executeRaw`
        DELETE p FROM SpotifyPlay p
        JOIN SpotifyPlay f ON f.userId = p.userId AND f.source = 'file' AND f.trackId = p.trackId
                          AND f.playedAt BETWEEN ${from - APART} AND ${to + APART} AND f.playedAt BETWEEN p.playedAt - ${APART} AND p.playedAt + ${APART}
        WHERE p.userId = ${userId} AND p.source = 'api' AND p.playedAt BETWEEN ${from} AND ${to}`;
    }
  }
  return gone;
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
    // The API names the artist of the song, the file that of the album
    const collected = await tx.spotifyPlay.findMany({
      where: { userId, source: 'api', trackId: { not: 'local' }, playedAt: { gte: from - APART, lte: to + APART } }, select: { trackId: true, artistName: true, artistId: true },
    });
    const songs = new Map(collected.map((p) => [p.trackId, p]));
    await dropCollected(tx, userId, [{ fromAt, toAt }]); // before: one with the very same second would keep the file's out
    // As one value: a statement with a place for each of thousands takes the database 200 MB, and it has 256
    const rows = plays.map(([playedAt, artist, trackId]) => {
      const song = songs.get(trackId);
      return [playedAt, trackId, song?.artistName ?? artists[artist], song?.artistId ?? null];
    });
    await tx.$executeRaw`
      INSERT IGNORE INTO SpotifyPlay (userId, playedAt, trackId, artistName, artistId, source)
      SELECT ${userId}, playedAt, trackId, artistName, artistId, 'file'
      FROM JSON_TABLE(${JSON.stringify(rows)}, '$[*]' COLUMNS (
        playedAt INT PATH '$[0]', trackId VARCHAR(22) PATH '$[1]', artistName VARCHAR(255) PATH '$[2]', artistId VARCHAR(22) PATH '$[3]'
      )) AS plays`;
    await dropCollected(tx, userId, [{ fromAt, toAt }]); // and now those just outside, which it takes the file's plays to know
    // What was missed between two looks is there now
    await tx.spotifyAccount.updateMany({ where: { userId, gapFrom: { gte: fromAt }, gapTo: { lte: toAt + APART } }, data: { gapFrom: null, gapTo: null } });
  }, { timeout: 30_000 }));
}

/**
 * After the last part. The file names the artist of the album, which for a compilation is nobody:
 * then the artist of the song, from the plays the API gave or by asking for the song.
 */
export async function finishHistory(userId: number): Promise<void> {
  const nobody = { userId, artistName: NOBODY };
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
