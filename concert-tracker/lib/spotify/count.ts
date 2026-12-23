/**
 * How often a user listened to each artist they follow (#165). Server only.
 *
 * Last.fm may have counted the same Spotify plays, so the two are never added up for the same
 * time: up to Last.fm's last answer (`playcountAt`) the larger number holds, and Spotify's plays
 * since then come on top. For 12 months the larger one holds, Last.fm's while it is younger than that.
 *
 * Last.fm's numbers stay as they are. What Spotify adds is kept beside them, so without Spotify's
 * plays the numbers are Last.fm's again.
 */
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';

const YEAR = 365 * 86_400;

export async function recountPlays(userId: number, now: number = Math.floor(Date.now() / 1000)): Promise<void> {
  const yearAgo = now - YEAR;
  // A number without a time is from before the times were stored: as old as the row at most.
  await retryWrite(() => prisma.$executeRaw`
    UPDATE UserArtist ua
    LEFT JOIN (
      SELECT f.id,
             SUM(p.playedAt <= COALESCE(f.playcountAt, IF(f.playcount > 0, f.updatedAt, 0))) AS before_lastfm,
             SUM(p.playedAt > COALESCE(f.playcountAt, IF(f.playcount > 0, f.updatedAt, 0))) AS since_lastfm,
             SUM(p.playedAt > ${yearAgo}) AS this_year
      FROM UserArtist f
      JOIN Artist a ON a.id = f.artistId
      JOIN SpotifyPlay p ON p.userId = f.userId AND p.artistName = a.name
      WHERE f.userId = ${userId}
      GROUP BY f.id
    ) s ON s.id = ua.id
    SET ua.extraPlays = GREATEST(ua.playcount, COALESCE(s.before_lastfm, 0)) + COALESCE(s.since_lastfm, 0) - ua.playcount,
        ua.extraPlays12 = IF(s.id IS NULL AND NOT EXISTS (SELECT 1 FROM SpotifyPlay WHERE userId = ${userId}), 0,
          GREATEST(IF(COALESCE(ua.playcountAt, ua.updatedAt) > ${yearAgo}, ua.playcount12month, 0), COALESCE(s.this_year, 0)) - ua.playcount12month)
    WHERE ua.userId = ${userId}`);
}
