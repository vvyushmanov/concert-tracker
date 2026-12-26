/**
 * How often a user listened to each artist they follow (#165). Server only.
 *
 * Until December 2026 Last.fm counted them, and its numbers stay as they are (#77). It may have counted
 * the same Spotify plays, so the two are never added up for the same time: up to Last.fm's last answer
 * (`playcountAt`) the larger number holds, and Spotify's plays since then come on top. For 12 months the
 * larger one holds, Last.fm's while it is younger than that; once Spotify's plays are known for the
 * whole year (the history file, #180), theirs alone.
 *
 * A play is that of the followed artist with its Spotify ID, else of the one with its name: Spotify writes some
 * differently (#394). It counts for one only. Of two with the same ID it is the one whose name it has. In the
 * history file it is the other way round: the name is the file's, the ID mostly what names.ts made of it.
 *
 * What Spotify adds is kept beside Last.fm's numbers. For 12 months it is less than nothing once Last.fm's
 * are too old, also for somebody without Spotify.
 */
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';

const YEAR = 365 * 86_400;
/** This long without an answer from Spotify, and its plays are no longer all of them. */
const SILENT = 7 * 86_400;

/** Every Spotify play since `since` is known: the history file reaches back that far, and from its end on they are collected. */
async function complete(userId: number, since: number, now: number): Promise<boolean> {
  const [range, account] = await Promise.all([
    prisma.spotifyFileRange.findFirst({ where: { userId }, orderBy: { fromAt: 'desc' } }), // one before it would mean a hole
    prisma.spotifyAccount.findUnique({ where: { userId } }),
  ]);
  return range !== null && range.fromAt <= since && account !== null && account.collectPlays && account.state !== 'ended'
    && account.checkedAt !== null && account.checkedAt > now - SILENT && account.wholeSince !== null && account.wholeSince <= range.toAt;
}

export async function recountPlays(userId: number, now: number = Math.floor(Date.now() / 1000)): Promise<void> {
  const yearAgo = now - YEAR;
  const alone = await complete(userId, yearAgo, now);
  // A number without a time is from before the times were stored: as old as the row at most.
  await retryWrite(() => prisma.$executeRaw`
    UPDATE UserArtist ua
    LEFT JOIN (
      SELECT f.id,
             SUM(p.playedAt <= COALESCE(f.playcountAt, IF(f.playcount > 0, f.updatedAt, 0))) AS before_lastfm,
             SUM(p.playedAt > COALESCE(f.playcountAt, IF(f.playcount > 0, f.updatedAt, 0))) AS since_lastfm,
             SUM(p.playedAt > ${yearAgo}) AS this_year
      FROM (
        SELECT artistName, artistId, source, MIN(followId) AS followId
        FROM (
          SELECT fits.*, MIN(rung) OVER (PARTITION BY artistName, artistId, source) AS best
          FROM (
            SELECT DISTINCT p.artistName, p.artistId, p.source, n.id AS followId, IF(p.artistId = a.spotifyId, 1, IF(p.source = 'file', 2, 4)) AS rung
            FROM UserArtist n JOIN Artist a ON a.id = n.artistId JOIN SpotifyPlay p ON p.userId = n.userId AND p.artistName = a.name
            WHERE n.userId = ${userId}
            UNION ALL
            SELECT DISTINCT p.artistName, p.artistId, p.source, i.id, 3
            FROM SpotifyPlay p JOIN Artist a ON a.spotifyId = p.artistId JOIN UserArtist i ON i.artistId = a.id AND i.userId = p.userId
            WHERE p.userId = ${userId}
          ) fits
        ) ranked
        WHERE rung = best
        GROUP BY artistName, artistId, source
      ) whose
      JOIN UserArtist f ON f.id = whose.followId
      JOIN SpotifyPlay p ON p.userId = f.userId AND p.artistName = whose.artistName AND p.artistId <=> whose.artistId AND p.source = whose.source
      GROUP BY f.id
    ) s ON s.id = ua.id
    SET ua.extraPlays = GREATEST(ua.playcount, COALESCE(s.before_lastfm, 0)) + COALESCE(s.since_lastfm, 0) - ua.playcount,
        ua.extraPlays12 = GREATEST(IF(NOT ${alone} AND COALESCE(ua.playcountAt, ua.updatedAt) > ${yearAgo}, ua.playcount12month, 0), COALESCE(s.this_year, 0)) - ua.playcount12month
    WHERE ua.userId = ${userId}`);
}
