/**
 * Which artist it is on Spotify (#178): the link MusicBrainz has for the artist's MBID, never a
 * search by name. For the player on the pages.
 *
 * MusicBrainz's search gives the links of 50 artists at once, and nearly all there are. An artist it
 * has none for is asked about alone: that takes a request each, so only so many per run, and until
 * then the artist stays as it is.
 *
 * `Artist.spotifyCheckedAt` is when MusicBrainz last answered, for this artist alone, that it has no
 * link. A failure stores nothing, so the next run asks again.
 */
import { prisma } from '@/lib/prisma';
import { failed } from '@/lib/providers/lookup';
import { MBIDS_AT_ONCE, spotifyIdOf, spotifyIdsOf } from '@/lib/providers/musicbrainz';
import { nowSec, RECHECK_S, store, type Run } from './run';

/** 1 to 4 s each, and the images of new artists come after them. */
const ALONE_PER_RUN = 100;

interface Todo {
  id: number;
  name: string;
  mbid: string;
}

/** Those to look up, the ones people will see first: followed by somebody, then on an upcoming concert, then the newest. */
async function pick(run: Run): Promise<Todo[]> {
  const now = nowSec();
  const todo = await prisma.artist.findMany({
    where: {
      AND: [run.artists, { mbid: { not: null } }, { mbid: { not: '' } }, { spotifyId: null },
        { OR: [{ spotifyCheckedAt: null }, { spotifyCheckedAt: { lt: now - RECHECK_S } }] }],
    },
    select: { id: true, name: true, mbid: true },
  });
  const artists = todo.map((a) => ({ ...a, mbid: a.mbid! }));
  if (artists.length < 2) return artists;
  const [follows, bills] = await Promise.all([
    prisma.userArtist.findMany({ distinct: ['artistId'], select: { artistId: true } }),
    prisma.artistConcert.findMany({ where: { concert: { dateEnd: { gte: now - 24 * 3600 } } }, distinct: ['artistId'], select: { artistId: true } }),
  ]);
  const [followed, upcoming] = [follows, bills].map((rows) => new Set(rows.map(({ artistId }) => artistId)));
  const rank = ({ id }: Todo) => (followed.has(id) ? 0 : upcoming.has(id) ? 1 : 2);
  // Of the followed ones, those on an upcoming concert come first, too
  return artists.sort((a, b) => rank(a) - rank(b) || Number(upcoming.has(b.id)) - Number(upcoming.has(a.id)) || b.id - a.id);
}

export async function findSpotifyIds(run: Run): Promise<{ found: number; without: number }> {
  const did = { found: 0, without: 0 };
  const guard = run.musicbrainz;
  const todo = await pick(run);
  if (todo.length === 0) return did;
  let answered = 0;

  /** null: MusicBrainz has no link. */
  const save = async (artist: Todo, spotifyId: string | null) => {
    const now = nowSec();
    answered++;
    // Not if the artist has got another MBID meanwhile, or an ID
    const stored = await store(run, artist, { mbid: artist.mbid, spotifyId: null }, spotifyId
      ? { spotifyId, spotifyIdSource: 'musicbrainz', spotifyCheckedAt: null, imageCheckedAt: null, updatedAt: now } // Spotify may have a photo (#181)
      : { spotifyCheckedAt: now });
    if (stored) did[spotifyId ? 'found' : 'without']++;
  };

  const alone: Todo[] = [];
  for (let at = 0; at < todo.length; at += MBIDS_AT_ONCE) {
    run.progress('spotify', at, todo.length, did.found);
    if (await guard.blocked(run.signal)) break;
    const batch = todo.slice(at, at + MBIDS_AT_ONCE);
    const result = await spotifyIdsOf(batch.map(({ mbid }) => mbid), run);
    await guard.record(result, run.signal);
    if (result.kind !== 'found') {
      console.warn(`${run.tag} Spotify links of ${batch.length} artists: ${result.detail}`);
      continue;
    }
    for (const artist of batch) {
      const id = result.value.get(artist.mbid);
      if (id) await save(artist, id);
      else alone.push(artist);
    }
  }

  const now = alone.slice(0, ALONE_PER_RUN);
  const before = did.found;
  for (const [n, artist] of now.entries()) {
    run.progress('spotify-alone', n, now.length, did.found - before); // each takes as long as 50 did before
    if (await guard.blocked(run.signal)) break;
    const result = await spotifyIdOf(artist.mbid, run);
    await guard.record(result, run.signal);
    if (failed(result)) console.warn(`${run.tag} Spotify link of ${artist.name}: ${result.detail} (asked again next run)`);
    else await save(artist, result.kind === 'found' ? result.value : null);
  }
  const waiting = alone.length - now.length;
  const left = todo.length - answered - waiting;
  if (left > 0 && (await guard.blocked(run.signal))) guard.skip(left);
  return did;
}
