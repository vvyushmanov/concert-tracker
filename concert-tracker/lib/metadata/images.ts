/**
 * Where an artist's image comes from, and the one way a job stores it (#69, docs/ARTIST_IMAGES.md).
 *
 * Sources, best first; every one is looked up by the artist's MBID or their ID on Spotify, never by
 * name, so a namesake's picture can't be attached:
 *
 *     fanart    fanart.tv: a photo of the artist (needs FANART_API_KEY)
 *     spotify   Spotify: a photo of the artist (#181; needs the app's own key there)
 *     coverart  the front cover of one of their releases: MusicBrainz lists the releases, the Cover
 *               Art Archive has the picture (no key)
 *
 * `Artist.imageSource` records which one it was. An image from any source but the best is a
 * fallback: the better ones are asked again after a month, and replace it when they have something.
 * The source of the stored image itself isn't asked again, unless somebody wants that (ASK_AGAIN).
 *
 * `Artist.imageCheckedAt` is when every source better than the stored image (all of them, for an
 * artist without one) last answered "nothing". It is written only if each of them really answered
 * (#64): one that failed or was paused leaves it empty, so the next run asks again. A source without
 * a key has not answered either: an artist nobody else has an image of is then asked about once a
 * day, so a key added later takes effect by the next day. Spotify is the exception: most servers have
 * no key for it, and saving one empties the stamps (lib/spotify/photos.ts).
 *
 * Spotify has a quota, and each artist of a request counts (#206, docs/SPOTIFY.md): it lasts for some
 * hundred a day. So those people see first come first, Spotify isn't asked about whom fanart.tv has a
 * photo of, and what it says is stored before anything else is asked.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { COVER_ART, frontCover } from '@/lib/providers/coverArt';
import { FANART, fanartImage, type Image } from '@/lib/providers/fanart';
import { ProviderGuard } from '@/lib/providers/guard';
import { failed, found, notFound, retryable, type Lookup } from '@/lib/providers/lookup';
import { releasesWithCover } from '@/lib/providers/musicbrainz';
import { PHOTOS_AT_ONCE, SPOTIFY, spotifyPhotos } from '@/lib/providers/spotifyPhotos';
import { spotifyApp } from '@/lib/spotify/account';
import type { SpotifyApp } from '@/lib/spotify/api';
import { isDue, nowSec, RECHECK_S, seenFirst, store, type Run } from './run';

/** Best first. */
const RANKING = ['fanart', 'spotify', 'coverart'] as const;
type SourceName = (typeof RANKING)[number];

/** While a better source has no key. */
const RECHECK_UNCONFIGURED_S = 24 * 3600;

/**
 * `imageCheckedAt` of an artist somebody wants to be asked about again, whatever image there is: an
 * admin, on the artist's page or for all of Spotify's photos. It stays until every source has answered.
 */
export const ASK_AGAIN = 0;

/** What the job knows about an artist's image. */
export interface Pictured {
  mbid: string | null;
  spotifyId: string | null;
  imageUrl: string | null;
  imageSource: string | null;
  imageCheckedAt: number | null;
}

const BASE62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** 128 bits as 22 digits. Spotify refuses a whole request for one that is more. */
export const isSpotifyId = (text: string | null): text is string =>
  /^[0-9A-Za-z]{22}$/.test(text ?? '') && [...text!].reduce((n, digit) => n * BigInt(62) + BigInt(BASE62.indexOf(digit)), BigInt(0)) < BigInt(2) ** BigInt(128);

const idFor = (source: SourceName, artist: Pictured): string | null =>
  source === 'spotify' ? (isSpotifyId(artist.spotifyId) ? artist.spotifyId : null) : artist.mbid || null;

/** Where the stored image is from. null: there is none. One without a source was stored before there were several: from fanart.tv. */
const sourceOf = ({ imageUrl, imageSource }: Pictured): SourceName | null =>
  imageUrl ? RANKING.find((name) => name === imageSource) ?? 'fanart' : null;

/** Which sources could give a better image than the stored one. That one's, too, if somebody wants it. */
function worthAsking(artist: Pictured): SourceName[] {
  const current = sourceOf(artist);
  if (current === null) return [...RANKING];
  return RANKING.slice(0, RANKING.indexOf(current) + (artist.imageCheckedAt === ASK_AGAIN ? 1 : 0));
}

/**
 * True if one of the sources there are could give the artist a (better) image, and hasn't said lately
 * that it has none. Without that, every run would ask again about thousands of obscure acts nobody
 * has an image of.
 */
export const needsLookup = (artist: Pictured, sources: ReadonlySet<SourceName>, now: number): boolean =>
  worthAsking(artist).some((name) => sources.has(name) && idFor(name, artist) !== null) && isDue(artist.imageCheckedAt, now);

interface Source {
  label: string;
  /** The providers one lookup calls. */
  guards: ProviderGuard[];
  /** How many artists it is asked about in one request. */
  atOnce: number;
  /** By the artists' MBIDs, or their IDs on Spotify. What it says about each. Counts the answer on its guards. */
  lookUp(ids: string[]): Promise<(id: string) => Lookup<Image>>;
}
type Sources = Map<SourceName, Source>;

/** Those there are keys for. */
async function sourcesOf(run: Run, fanartKey: string | null, app: SpotifyApp | null): Promise<Sources> {
  const sources: Sources = new Map();

  if (fanartKey) {
    const guard = await ProviderGuard.load(FANART, 'fanart.tv', run.tag);
    sources.set('fanart', {
      label: 'fanart.tv',
      guards: [guard],
      atOnce: 1,
      async lookUp([mbid]) {
        const result = await fanartImage(mbid, fanartKey, run);
        await guard.record(result, run.signal);
        return () => result;
      },
    });
  }

  if (app) {
    const guard = await ProviderGuard.load(SPOTIFY, 'Spotify', run.tag);
    const ask = spotifyPhotos(app, run);
    sources.set('spotify', {
      label: 'Spotify',
      guards: [guard],
      atOnce: PHOTOS_AT_ONCE,
      async lookUp(ids) {
        const result = await ask([...new Set(ids)]);
        await guard.record(result, run.signal);
        if (result.kind !== 'found') return () => result;
        return (id) => {
          const url = result.value.get(id);
          return url ? found({ url, what: 'photo' }) : notFound('no photo');
        };
      },
    });
  }

  const archive = await ProviderGuard.load(COVER_ART, 'Cover Art Archive', run.tag);
  async function coverOf(mbid: string): Promise<Lookup<Image>> {
    const releases = await releasesWithCover(mbid, run);
    await run.musicbrainz.record(releases, run.signal);
    if (releases.kind !== 'found') return releases;
    for (const release of releases.value) {
      if (await archive.blocked(run.signal)) return retryable('Cover Art Archive paused');
      const cover = await frontCover(release, run);
      await archive.record(cover, run.signal);
      if (cover.kind !== 'not_found') return cover;
    }
    return notFound(`no front cover in ${releases.value.length} release(s) that should have one`);
  }
  sources.set('coverart', {
    label: 'Cover Art Archive',
    guards: [run.musicbrainz, archive],
    atOnce: 1,
    async lookUp([mbid]) {
      const result = await coverOf(mbid);
      return () => result;
    },
  });
  return sources;
}

const blockedGuards = async ({ guards }: Source, signal?: AbortSignal) => {
  const blocked: ProviderGuard[] = [];
  for (const guard of guards) if (await guard.blocked(signal)) blocked.push(guard);
  return blocked;
};

/** What the sources said about one artist. */
interface Answer {
  image: Image | null;
  source: SourceName | null;
  /** Those that gave no answer. Without any, all that were asked before `source` said "nothing". */
  failures: string[];
  /** A better source was not asked: it has no key. */
  unconfigured: boolean;
  /** Spotify was not asked about an artist it knows, for the same reason. */
  withoutSpotify: boolean;
  /** The source of the stored image doesn't have it any more. */
  gone: boolean;
}

/**
 * Ask the sources that could have a better image than the stored one, in order, until one has. Each
 * about all of `artists` before the next one, so that Spotify is asked in one request, and only about
 * those fanart.tv has nothing of. `settled` gets an artist as soon as nobody is left to ask.
 */
async function find<A extends Pictured>(run: Run, sources: Sources, artists: A[], settled: (artist: A, answer: Answer) => Promise<void>): Promise<void> {
  interface Open { artist: A; names: SourceName[]; answer: Answer }
  const open = new Set(artists.map((artist): Open => ({
    artist,
    names: worthAsking(artist),
    answer: { image: null, source: null, failures: [], unconfigured: false, withoutSpotify: false, gone: false },
  })));

  for (const [rank, name] of RANKING.entries()) {
    const source = sources.get(name);
    const settle = async (some: Iterable<Open>) => {
      for (const one of some) {
        if (!one.answer.image && one.names.some((other) => RANKING.indexOf(other) > rank)) continue;
        if (open.delete(one)) await settled(one.artist, one.answer);
      }
    };

    const toAsk: { one: Open; id: string }[] = [];
    for (const one of open) {
      if (!one.names.includes(name)) continue;
      const id = idFor(name, one.artist);
      if (source) id && toAsk.push({ one, id });
      else if (name !== 'spotify') one.answer.unconfigured = true;
      else if (id) one.answer.withoutSpotify = true;
    }
    for (let at = 0; source && at < toAsk.length; at += source.atOnce) {
      const batch = toAsk.slice(at, at + source.atOnce);
      const blocked = await blockedGuards(source, run.signal);
      blocked.forEach((guard) => guard.skip(batch.length));
      const say = blocked.length > 0 ? null : await source.lookUp(batch.map(({ id }) => id));
      for (const { one: { artist, names, answer }, id } of batch) {
        const result = say?.(id);
        if (!result) answer.failures.push(`${source.label}: paused`);
        else if (result.kind === 'found') Object.assign(answer, { image: result.value, source: name });
        else if (failed(result)) answer.failures.push(`${source.label}: ${result.detail}`);
        else if (name === sourceOf(artist)) {
          // It was taken down, so its address is dead or will be: what else is there?
          answer.gone = true;
          names.push(...RANKING.slice(rank + 1));
        }
      }
      await settle(batch.map(({ one }) => one));
    }
    await settle(open);
  }
}

/** What is stored after that. null: nothing, a later run asks again. */
function toStore({ image, source, failures, unconfigured, gone }: Answer, now: number): Prisma.ArtistUpdateManyMutationInput | null {
  if (image) {
    // A better source without a key is asked as soon as it has one; Spotify's photo can wait for that
    const settled = source !== 'fanart' && failures.length === 0 && (source === 'spotify' || !unconfigured);
    return { imageUrl: image.url, imageSource: source, updatedAt: now, imageCheckedAt: settled ? now : null };
  }
  if (failures.length > 0) return null;
  return {
    imageCheckedAt: unconfigured ? now - RECHECK_S + RECHECK_UNCONFIGURED_S : now, // runs out in a day
    ...(gone && { imageUrl: null, imageSource: null, updatedAt: now }),
  };
}

async function fanartKey(): Promise<string | null> {
  return (await prisma.setting.findUnique({ where: { key: 'FANART_API_KEY' } }))?.value.trim() || null;
}

export async function findImages(run: Run): Promise<{ found: number; without: number }> {
  const did = { found: 0, without: 0 };
  const [key, app, artists] = await Promise.all([fanartKey(), spotifyApp(), prisma.artist.findMany({
    where: { AND: [run.artists, { OR: [{ mbid: { not: null } }, { spotifyId: { not: null } }] }] },
    orderBy: { id: 'asc' },
    select: { id: true, name: true, mbid: true, spotifyId: true, imageUrl: true, imageSource: true, imageCheckedAt: true },
  })]);
  const configured = new Set(RANKING.filter((name) => name === 'coverart' || (name === 'fanart' ? key : app)));
  const start = nowSec();
  const due = await seenFirst(artists.filter((artist) => needsLookup(artist, configured, start)));
  if (due.length === 0) return did;
  // Who has a photo from Spotify can wait for the others
  const todo = [false, true].flatMap((has) => due.filter((artist) => (sourceOf(artist) === 'spotify') === has));

  const sources = await sourcesOf(run, key, app);
  for (const { guards } of sources.values()) guards.forEach((guard) => run.guards.add(guard));
  let done = 0;
  const progress = () => run.progress('images', done, todo.length, did.found);
  progress();

  const settled = async (artist: (typeof todo)[number], answer: Answer) => {
    done++;
    for (const failure of answer.failures) console.warn(`${run.tag} Image of ${artist.name}: ${failure} (asked again next run)`);
    if (!answer.image && answer.failures.length === 0) did.without++;
    const data = toStore(answer, nowSec());
    // Its key was saved while this run was at work: the next one has it
    if (data && answer.withoutSpotify && (await spotifyApp())) data.imageCheckedAt = null;
    const { mbid, spotifyId, imageUrl } = artist;
    const stored = data && (await store(run, artist, { mbid, spotifyId, imageUrl }, data));
    if (stored && answer.image) {
      did.found++;
      console.log(`${run.tag} Image of ${artist.name}: ${answer.image.url} (${answer.source}, ${answer.image.what})`);
    }
    progress();
  };
  for (let at = 0; at < todo.length; at += PHOTOS_AT_ONCE) {
    const blocked = await Promise.all([...sources.values()].map((source) => blockedGuards(source, run.signal)));
    if (blocked.every((guards) => guards.length > 0)) {
      new Set(blocked.flat()).forEach((guard) => guard.skip(todo.length - at));
      break;
    }
    await find(run, sources, todo.slice(at, at + PHOTOS_AT_ONCE), settled);
  }
  return did;
}
