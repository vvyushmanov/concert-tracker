/**
 * MBIDs for artists without one, from MusicBrainz: by the artist's ID on Spotify where there is one,
 * else by the exact name. Only an empty MBID is filled. One that is stored is never replaced: a guess
 * must not change who an artist is, and whose image that is (#64).
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { failed, notFound, type Lookup } from '@/lib/providers/lookup';
import { artistsOnSpotify, IDS_AT_ONCE, mbidByName, spotifyIdOf } from '@/lib/providers/musicbrainz';
import { nowSec, RECHECK_S, store, type Run } from './run';

const NONE: Prisma.ArtistWhereInput = { OR: [{ mbid: null }, { mbid: '' }] };

/** The artists still to look up: without an MBID, and not one that MusicBrainz said lately it doesn't have. */
export const withoutMbid = (now: number): Prisma.ArtistWhereInput => ({
  AND: [NONE, { OR: [{ mbidCheckedAt: null }, { mbidCheckedAt: { lt: now - RECHECK_S } }] }],
});

interface Todo {
  id: number;
  name: string;
  mbidSource: string | null;
  spotifyId: string | null;
}

export async function findMbids(run: Run): Promise<{ found: number; without: number }> {
  const did = { found: 0, without: 0 };
  const todo: Todo[] = await prisma.artist.findMany({
    where: { AND: [run.artists, withoutMbid(nowSec())] },
    orderBy: { id: 'asc' },
    select: { id: true, name: true, mbidSource: true, spotifyId: true },
  });
  if (todo.length === 0) return did;
  run.progress('mbids', 0, todo.length, 0);

  const save = async (artist: Todo, mbid: string, how: string) => {
    const now = nowSec();
    const stored = await store(run, artist, NONE, {
      // What the others said was about an artist without this MBID
      mbid: mbid.toLowerCase(), mbidSource: 'musicbrainz', mbidCheckedAt: null, spotifyCheckedAt: null, imageCheckedAt: null, updatedAt: now,
    });
    if (!stored) return;
    did.found++;
    console.log(`${run.tag} MBID of ${artist.name}, by ${how}: ${mbid}`);
  };

  const { owners, unanswered } = await bySpotifyId(run, todo.flatMap(({ spotifyId }) => spotifyId || []));
  const byName: Todo[] = [];
  for (const artist of todo) {
    const owner = artist.spotifyId && owners.get(artist.spotifyId);
    if (owner) await save(artist, owner, 'its Spotify link');
    // Without an answer the name alone might be a stranger's: left for a later run
    else if (!artist.spotifyId || !unanswered.has(artist.spotifyId)) byName.push(artist);
  }

  const before = todo.length - byName.length;
  for (const [n, artist] of byName.entries()) {
    run.progress('mbids', before + n, todo.length, did.found);
    if (await run.musicbrainz.blocked(run.signal)) {
      run.musicbrainz.skip(byName.length - n);
      break;
    }
    const result = await lookUp(run, artist);
    if (result.kind === 'found') await save(artist, result.value, 'name');
    else if (failed(result)) console.warn(`${run.tag} MBID of ${artist.name}: ${result.detail} (asked again next run)`);
    else {
      console.log(`${run.tag} MusicBrainz has no ${artist.name}: ${result.detail}`); // not asked again for a month: say why
      if (await store(run, artist, NONE, { mbidCheckedAt: nowSec() })) did.without++;
    }
  }
  return did;
}

/** By name. An artist that had a stranger's MBID (#78) gets a new one only by its name itself, not by an alias. */
async function lookUp(run: Run, artist: Todo): Promise<Lookup<string>> {
  if (artist.mbidSource === 'none') return notFound('whoever added them has said so');
  const result = await mbidByName(artist.name, artist.mbidSource !== 'rejected', run);
  await run.musicbrainz.record(result, run.signal);
  if (result.kind !== 'found' || !artist.spotifyId) return result;
  // Nobody links the ID. If who has the name is linked to another one, it is a namesake
  const theirs = await spotifyIdOf(result.value, run);
  await run.musicbrainz.record(theirs, run.signal);
  if (failed(theirs)) return theirs;
  return theirs.kind === 'found' && theirs.value !== artist.spotifyId ? notFound(`${result.value} is somebody else on Spotify`) : result;
}

/** Who has these Spotify IDs, as far as MusicBrainz links them to exactly one artist, and those that got no answer. */
async function bySpotifyId(run: Run, ids: string[]): Promise<{ owners: Map<string, string>; unanswered: Set<string> }> {
  const owners = new Map<string, string>();
  const unanswered = new Set(ids);
  for (let at = 0; at < ids.length; at += IDS_AT_ONCE) {
    if (await run.musicbrainz.blocked(run.signal)) {
      run.musicbrainz.skip(ids.length - at);
      break;
    }
    const batch = ids.slice(at, at + IDS_AT_ONCE);
    const result = await artistsOnSpotify(batch, run);
    await run.musicbrainz.record(result, run.signal);
    if (result.kind !== 'found') continue;
    batch.forEach((id) => unanswered.delete(id));
    for (const [id, mbids] of result.value) if (new Set(mbids).size === 1) owners.set(id, mbids[0]);
  }
  return { owners, unanswered };
}
