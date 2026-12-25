/**
 * Whom a user means by a name they have typed (#350). Without it a typo became an artist of its own that no page ever
 * names, and of five Gojiras nobody said which. MusicBrainz is asked before anything is stored, and the artist is kept
 * with its MBID. It is often busy: then the user decides, to try again or to add the name as it is.
 *
 * Server only.
 */
import { choicesOf, nameFor, type Named } from '@/lib/artistNames';
import { prisma } from '@/lib/prisma';
import { failed, type Asker, type Lookup } from '@/lib/providers/lookup';
import { artistsNamed, profileOf } from '@/lib/providers/musicbrainz';
import { retryWrite } from '@/lib/retryWrite';

/** Somebody waits for it. At times three of four answers are "busy", and it may be asked once a second: then one name in fifty has none by now. An object, so that a test waits less. */
export const PATIENCE = { ms: 15_000 };
/** What it said of those it has offered, so that nobody waits for it twice. On globalThis: the two routes are separate bundles, each with its own copy of this module. */
const offered = ((globalThis as { __offeredArtists?: Map<string, Named> }).__offeredArtists ??= new Map());
const MOST_OFFERED = 1000;
const LONGEST = 255;

/** Null: no answer in time. */
async function inTime<T>(ask: (who: Asker) => Promise<Lookup<T>>): Promise<Exclude<Lookup<T>, { kind: 'retryable' | 'config_error' }> | null> {
  const signal = AbortSignal.timeout(PATIENCE.ms);
  try {
    const answer = await ask({ tag: '[artists]', signal, isWaitedFor: true });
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
  const ours = await prisma.artist.findMany({ where: { mbid: { in: choices.map((c) => c.id) } }, select: { mbid: true, name: true, userStats: { where: { userId }, select: { id: true } } } });
  return {
    isBusy: false, isSure,
    choices: choices.map((c) => {
      const here = ours.filter((a) => a.mbid!.toLowerCase() === c.id.toLowerCase());
      const theirs = here.find((a) => a.userStats.length > 0);
      return { mbid: c.id, name: (theirs ?? here[0])?.name ?? nameFor(typed, c), about: c.about, following: theirs !== undefined };
    }),
  };
}

/**
 * The artist of that MBID, a new one if we have nobody. What the browser says besides is only what was typed: the name
 * comes from MusicBrainz. What else that knows, their site and other names, the concert search asks for itself
 * (concertSearch/job.ts). 'namesake': another artist has the name here, and a name is one artist's.
 */
export async function artistByMbid(mbid: string, typed: string): Promise<{ id: number; created: boolean } | 'busy' | 'unknown' | 'namesake'> {
  const known = await prisma.artist.findFirst({ where: { mbid }, orderBy: [{ userStats: { _count: 'desc' } }, { id: 'asc' }], select: { id: true } });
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
    const now = Math.floor(Date.now() / 1000);
    const theirs = { mbid: mbid.toLowerCase(), mbidSource: 'musicbrainz', updatedAt: now };
    const named = await tx.artist.findUnique({ where: { name }, select: { id: true, mbid: true, _count: { select: { userStats: true, concerts: true } } } });
    if (!named) return { id: (await tx.artist.create({ data: { name, ...theirs, createdAt: now }, select: { id: true } })).id, created: true };
    if (named.mbid) return named.mbid.toLowerCase() === theirs.mbid ? { id: named.id, created: false } : 'namesake';
    // Somebody's already, and nobody has said which one of that name: that isn't this user's to decide for them
    if (named._count.userStats === 0 && named._count.concerts === 0) await tx.artist.update({ where: { id: named.id }, data: theirs });
    return { id: named.id, created: false };
  }));
}
