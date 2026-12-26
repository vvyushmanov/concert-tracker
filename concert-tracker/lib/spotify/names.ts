/**
 * Artists whom Spotify writes differently (#394), docs/SPOTIFY.md: in other letters, or with a longer or newer
 * name. The history file has names only, so their plays would count for nobody. Spotify is asked what it
 * calls those the user follows and has no play of under our name, and the file's plays of that name get
 * its ID, by which they are counted (count.ts). Server only.
 */
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { artistNames } from './api';
import { asUser } from './token';

/** Artists in one request, each of which costs one of the quota they share with the photos, and requests in one go. */
const AT_ONCE = 50;
const MOST_REQUESTS = 4;
const HALF_HOUR = 1800;
const DAY = 86_400;

/** Spotify's names by their ID, '' for one it doesn't have any more: asked once while this process lives. And who isn't asked for before when. */
interface Known { names: Map<string, string>; notBefore: Map<number, number> }
/** On globalThis: the start-up hook and the routes are separate bundles, as in token.ts. */
const known = ((globalThis as { __spotifyNames?: Known }).__spotifyNames ??= { names: new Map(), notBefore: new Map() });

/** Give the file's plays of such artists their ID. Without an answer from Spotify they stay as they are until the next try. */
export async function findRenamed(userId: number, now: number = Math.floor(Date.now() / 1000)): Promise<void> {
  if (!(await prisma.spotifyPlay.findFirst({ where: { userId, source: 'file', artistId: null }, select: { playedAt: true } }))) return;
  // Whom the user took from Spotify has Spotify's name already
  const silent = (await prisma.$queryRaw<{ id: string }[]>`
    SELECT a.spotifyId AS id FROM UserArtist f JOIN Artist a ON a.id = f.artistId
    WHERE f.userId = ${userId} AND a.spotifyId IS NOT NULL AND NOT a.spotifyIdSource <=> 'user'
      AND NOT EXISTS (SELECT 1 FROM SpotifyPlay p WHERE p.userId = f.userId AND p.artistName = a.name)
    ORDER BY f.playcount DESC, f.id`).map((a) => a.id);

  const open = [...new Set(silent.filter((id) => !known.names.has(id)))].slice(0, AT_ONCE * MOST_REQUESTS);
  if ((known.notBefore.get(userId) ?? 0) <= now) {
    for (let i = 0; i < open.length; i += AT_ONCE) {
      const ids = open.slice(i, i + AT_ONCE);
      const answer = await asUser(userId, (access) => artistNames(access, ids), now);
      if (answer.kind !== 'ok') {
        console.warn(`[job=spotify] user ${userId}: ${open.length - i} artist(s) without Spotify's name for them: ${answer.detail}`);
        // Who isn't connected may be at any moment
        if (answer.kind !== 'ended') known.notBefore.set(userId, now + (answer.kind === 'retry' ? Math.max(HALF_HOUR, answer.afterSeconds ?? 0) : DAY));
        break;
      }
      for (const id of ids) known.names.set(id, answer.value.get(id) ?? '');
    }
  }

  for (const id of silent) {
    const name = known.names.get(id);
    if (!name) continue;
    // Not when they follow somebody of that name: the file can't say which of the two it means
    await retryWrite(() => prisma.$executeRaw`
      UPDATE SpotifyPlay SET artistId = ${id}
      WHERE userId = ${userId} AND artistName = ${name} AND artistId IS NULL
        AND NOT EXISTS (SELECT 1 FROM UserArtist f JOIN Artist a ON a.id = f.artistId WHERE f.userId = ${userId} AND a.name = ${name})`);
  }
}
