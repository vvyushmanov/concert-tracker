/**
 * Artists whom Spotify writes differently (#394), docs/SPOTIFY.md: in other letters, or with a longer or newer
 * name. The history file has names only, so their plays would count for nobody. Spotify is asked what it
 * calls those the user follows and has no play of under our name, and the file's plays of that name get
 * its ID, by which they are counted (count.ts). Asked with the app's own key, as the photos are, and with
 * their pause and their quota: the user needn't be connected. Server only.
 */
import { isSpotifyId } from '@/lib/metadata/images';
import { prisma } from '@/lib/prisma';
import { ProviderGuard } from '@/lib/providers/guard';
import { failed } from '@/lib/providers/lookup';
import { PHOTOS_AT_ONCE, SPOTIFY, spotifyNames } from '@/lib/providers/spotifyPhotos';
import { retryWrite } from '@/lib/retryWrite';
import { spotifyApp } from './account';

/** In one go. Each artist of a request costs one of the quota. */
const MOST_REQUESTS = 4;

/** Spotify's names by their ID, '' for one it doesn't have any more: asked once while this process lives. On globalThis: the start-up hook and the routes are separate bundles. */
const names = ((globalThis as { __spotifyNames?: Map<string, string> }).__spotifyNames ??= new Map());

/** Give the file's plays of such artists their ID. Without an answer from Spotify they stay as they are until the next try. `shared`: the guard of a run for several users. */
export async function findRenamed(userId: number, shared?: ProviderGuard): Promise<void> {
  if (!(await prisma.spotifyPlay.findFirst({ where: { userId, source: 'file', artistId: null }, select: { playedAt: true } }))) return;
  // Whom the user took from Spotify has Spotify's name already
  const silent = (await prisma.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT a.spotifyId AS id FROM UserArtist f JOIN Artist a ON a.id = f.artistId
    WHERE f.userId = ${userId} AND a.spotifyId IS NOT NULL AND NOT a.spotifyIdSource <=> 'user'
      AND NOT EXISTS (SELECT 1 FROM SpotifyPlay p WHERE p.userId = f.userId AND p.artistName = a.name)`).map((a) => a.id).filter(isSpotifyId);
  if (!(await learn(silent.filter((id) => !names.has(id)), `[job=spotify] user ${userId}:`, shared))) return;

  const known = silent.flatMap((id) => (names.get(id) ? [[id, names.get(id)]] : []));
  if (known.length === 0) return;
  // A name that two of them have there says nothing about whose plays they are, and one they follow is that artist's
  await retryWrite(() => prisma.$executeRaw`
    UPDATE SpotifyPlay p JOIN (
      SELECT name COLLATE utf8mb4_unicode_ci AS name, MIN(id) AS id
      FROM JSON_TABLE(${JSON.stringify(known)}, '$[*]' COLUMNS (id VARCHAR(22) PATH '$[0]', name VARCHAR(255) PATH '$[1]')) t
      GROUP BY name COLLATE utf8mb4_unicode_ci HAVING COUNT(*) = 1
    ) theirs ON p.artistName = theirs.name
    SET p.artistId = theirs.id
    WHERE p.userId = ${userId} AND p.source = 'file' AND p.artistId IS NULL
      AND NOT EXISTS (SELECT 1 FROM UserArtist f JOIN Artist a ON a.id = f.artistId WHERE f.userId = ${userId} AND a.name = theirs.name)`);
}

/** Are all of them known now? Before that, a name may still turn out to be that of two. */
async function learn(ids: string[], tag: string, shared?: ProviderGuard): Promise<boolean> {
  if (ids.length === 0) return true;
  const app = await spotifyApp();
  if (!app) return false;
  const guard = shared ?? await ProviderGuard.load(SPOTIFY, 'Spotify', tag);
  const ask = spotifyNames(app, { tag });
  for (let i = 0; i < Math.min(ids.length, PHOTOS_AT_ONCE * MOST_REQUESTS); i += PHOTOS_AT_ONCE) {
    if (await guard.blocked(undefined, false)) return false;
    const batch = ids.slice(i, i + PHOTOS_AT_ONCE);
    const answer = await ask(batch);
    await guard.record(answer, undefined, false);
    if (failed(answer)) console.warn(`${tag} ${ids.length - i} artist(s) without Spotify's name for them: ${answer.detail}`);
    if (answer.kind !== 'found') return false;
    for (const id of batch) names.set(id, answer.value.get(id) ?? '');
  }
  return ids.every((id) => names.has(id));
}
