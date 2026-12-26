/**
 * Whom a user means by a name they have typed (#350). Without it a typo became an artist of its own that no page ever
 * names, and of five Gojiras nobody said which. MusicBrainz is asked before anything is stored, and the artist is kept
 * with its MBID. It is often busy: then the user decides, to try again or to add the name as it is.
 *
 * Server only.
 */
import type { Prisma } from '@prisma/client';
import { choicesOf, nameFor, type Named } from '@/lib/artistNames';
import { prisma } from '@/lib/prisma';
import { ProviderGuard } from '@/lib/providers/guard';
import { failed, type Asker, type Lookup } from '@/lib/providers/lookup';
import { artistsNamed, MUSICBRAINZ, profileOf } from '@/lib/providers/musicbrainz';
import { retryWrite } from '@/lib/retryWrite';

/** Somebody waits for it. At times three of four answers are "busy", and it may be asked once a second: then one name in fifty has none by now. An object, so that a test waits less. */
export const PATIENCE = { ms: 15_000 };
/** What it said of those it has offered, so that nobody waits for it twice. On globalThis: the two routes are separate bundles, each with its own copy of this module. */
const offered = ((globalThis as { __offeredArtists?: Map<string, Named> }).__offeredArtists ??= new Map());
const MOST_OFFERED = 1000;
const LONGEST = 255;

/** Null: no answer in time, or it wants to be left alone for a while. */
async function inTime<T>(ask: (who: Asker) => Promise<Lookup<T>>): Promise<Exclude<Lookup<T>, { kind: 'retryable' | 'config_error' }> | null> {
  const signal = AbortSignal.timeout(PATIENCE.ms);
  const guard = await ProviderGuard.load(MUSICBRAINZ, 'MusicBrainz', '[artists]');
  if (await guard.blocked(undefined, false)) return null;
  try {
    const answer = await ask({ tag: '[artists]', signal, isWaitedFor: true });
    await guard.record(answer, undefined, false);
    if (!failed(answer)) return answer;
    console.warn(`[artists] MusicBrainz: ${answer.detail}`);
  } catch (e) {
    if (!signal.aborted) throw e;
    console.warn(`[artists] MusicBrainz: no answer in ${PATIENCE.ms / 1000} s`);
  }
  return null;
}

export interface Choice {
  mbid: string;
  /** What they are called here, or will be. */
  name: string;
  about: string | null;
  following: boolean;
}
export interface LookedUp {
  isBusy: boolean;
  /** The first of them is it. */
  isSure: boolean;
  choices: Choice[];
}

export async function lookUpArtist(userId: number, typed: string): Promise<LookedUp> {
  const answer = await inTime((who) => artistsNamed(typed, who));
  if (!answer) return { isBusy: true, isSure: false, choices: [] };
  const { choices, isSure } = choicesOf(typed, answer.kind === 'found' ? answer.value.filter((c) => c.name.length <= LONGEST) : []);
  for (const c of choices) offered.set(c.id.toLowerCase(), c);
  for (const old of [...offered.keys()].slice(0, -MOST_OFFERED)) offered.delete(old);
  return {
    isBusy: false, isSure,
    choices: await Promise.all(choices.map(async (c) => {
      const name = nameFor(typed, c);
      const here = await ourArtist(prisma, userId, c.id, name);
      return { mbid: c.id, name: here?.name ?? name, about: c.about, following: here?.kind === 'theirs' && here.isFollowed };
    })),
  };
}

type Ours = { kind: 'theirs' | 'free' | 'namesake'; id: number; name: string; mbid: string | null; isFollowed: boolean };
const chosenFrom = (userId: number) => ({
  id: true, name: true, mbid: true, mbidSource: true, _count: { select: { userStats: true, concerts: true } }, userStats: { where: { userId }, select: { id: true } },
}) satisfies Prisma.ArtistSelect;

/** Of that MBID the one the user follows, else the one most do. Only one that came from MusicBrainz's own answer counts, an older one may be a stranger's (#64). */
async function ofMbid(db: Prisma.TransactionClient, userId: number, mbid: string): Promise<Ours | null> {
  const all = await db.artist.findMany({ where: { mbid, mbidSource: 'musicbrainz' }, orderBy: [{ userStats: { _count: 'desc' } }, { id: 'asc' }], select: chosenFrom(userId) });
  const one = all.find((a) => a.userStats.length > 0) ?? all[0];
  return one ? { kind: 'theirs', id: one.id, name: one.name, mbid: one.mbid, isFollowed: one.userStats.length > 0 } : null;
}

/** Else whoever has the name. 'free': nobody follows them, and there are no concerts. 'namesake': that is somebody else. */
async function ourArtist(db: Prisma.TransactionClient, userId: number, mbid: string, name: string): Promise<Ours | null> {
  const known = await ofMbid(db, userId, mbid);
  if (known) return known;
  const named = await db.artist.findUnique({ where: { name }, select: chosenFrom(userId) });
  if (!named) return null;
  const isUnused = named._count.userStats === 0 && named._count.concerts === 0;
  const isAnother = !!named.mbid && named.mbid.toLowerCase() !== mbid.toLowerCase();
  // An older MBID is nearly always right, too: somebody's artist isn't taken for one with another
  const kind = isAnother && (named.mbidSource === 'musicbrainz' || !isUnused) ? 'namesake'
    : isUnused ? 'free'
    // Whoever added them said that it is none of those MusicBrainz has. Of any other nobody has said who it is, and that isn't this user's to decide for the others
    : named.mbidSource === 'none' ? 'namesake' : 'theirs';
  return { kind, id: named.id, name: named.name, mbid: named.mbid, isFollowed: named.userStats.length > 0 };
}

/**
 * The artist of that MBID, a new one if we have nobody. What the browser says besides is only what was typed: the name
 * comes from MusicBrainz. What else that knows, their site and other names, the concert search asks for itself
 * (concertSearch/job.ts). 'namesake': another artist has the name here, and a name is one artist's.
 */
export async function artistByMbid(userId: number, mbid: string, typed: string): Promise<{ id: number; created: boolean } | 'busy' | 'unknown' | 'namesake'> {
  const known = await ofMbid(prisma, userId, mbid);
  if (known) return { id: known.id, created: false };
  let who = offered.get(mbid.toLowerCase());
  if (!who) {
    const answer = await inTime((asker) => profileOf(mbid, asker));
    if (!answer) return 'busy';
    if (answer.kind === 'not_found') return 'unknown';
    who = answer.value;
  }
  const name = nameFor(typed, who);
  if (name.length > LONGEST) return 'unknown';
  return retryWrite(() => prisma.$transaction(async (tx) => {
    // Of two at the same moment, who may have typed it in two alphabets, the second one waits here or is done again
    await tx.$queryRaw`SELECT id FROM Artist WHERE mbid = ${mbid} FOR UPDATE`;
    const here = await ourArtist(tx, userId, mbid, name);
    const now = Math.floor(Date.now() / 1000);
    const theirs = { mbid: mbid.toLowerCase(), mbidSource: 'musicbrainz', updatedAt: now };
    if (!here) return { id: (await tx.artist.create({ data: { name, ...theirs, createdAt: now }, select: { id: true } })).id, created: true };
    if (here.kind === 'namesake') return 'namesake';
    if (here.kind === 'free' && here.mbid?.toLowerCase() === theirs.mbid) await tx.artist.update({ where: { id: here.id }, data: theirs });
    else if (here.kind === 'free') {
      // What was known of whoever had the name before may be about somebody else: it is looked up and searched for anew
      await tx.artist.update({ where: { id: here.id }, data: { ...theirs, mbidCheckedAt: null, imageUrl: null, imageSource: null, imageCheckedAt: null, spotifyId: null, spotifyIdSource: null, spotifyCheckedAt: null } });
      await tx.artistSearch.deleteMany({ where: { artistId: here.id } });
    }
    return { id: here.id, created: false };
  }));
}
