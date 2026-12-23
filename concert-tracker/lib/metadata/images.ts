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
 *
 * `Artist.imageCheckedAt` is when every source better than the stored image (all of them, for an
 * artist without one) last answered "nothing". It is written only if each of them really answered
 * (#64): one that failed or was paused leaves it empty, so the next run asks again. A source without
 * a key has not answered either: an artist nobody else has an image of is then asked about once a
 * day, so a key added later takes effect by the next day. Spotify is the exception: most servers have
 * no key for it, and saving one empties the stamps (lib/spotify/photos.ts).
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
import { isDue, nowSec, RECHECK_S, store, type Run } from './run';

/** Best first. */
const RANKING = ['fanart', 'spotify', 'coverart'] as const;
type SourceName = (typeof RANKING)[number];

/** While a better source has no key. */
const RECHECK_UNCONFIGURED_S = 24 * 3600;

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

/** Which sources could give a better image than `current`. Spotify itself, too: a photo that was replaced there may be gone. */
function worthAsking(current: SourceName | null): SourceName[] {
  if (current === null) return [...RANKING];
  const better = RANKING.slice(0, RANKING.indexOf(current));
  return current === 'spotify' ? [...better, 'spotify'] : better;
}

/**
 * True if one of the sources there are could give the artist a (better) image, and hasn't said lately
 * that it has none. Without that, every run would ask again about thousands of obscure acts nobody
 * has an image of.
 */
export const needsLookup = (artist: Pictured, sources: ReadonlySet<SourceName>, now: number): boolean =>
  worthAsking(sourceOf(artist)).some((name) => sources.has(name) && idFor(name, artist) !== null) && isDue(artist.imageCheckedAt, now);

interface Source {
  label: string;
  /** The providers one lookup calls. */
  guards: ProviderGuard[];
  /** By the artist's MBID, or their ID on Spotify. Counts the answer on its guards. */
  lookUp(id: string): Promise<Lookup<Image>>;
}
type Sources = Map<SourceName, Source>;

/** Those there are keys for. `expected`: the Spotify IDs this run will ask about, so that one request does for many. */
async function sourcesOf(run: Run, fanartKey: string | null, app: SpotifyApp | null, expected: string[]): Promise<Sources> {
  const sources: Sources = new Map();

  if (fanartKey) {
    const guard = await ProviderGuard.load(FANART, 'fanart.tv', run.tag);
    sources.set('fanart', {
      label: 'fanart.tv',
      guards: [guard],
      async lookUp(mbid) {
        const result = await fanartImage(mbid, fanartKey, run);
        await guard.record(result, run.signal);
        return result;
      },
    });
  }

  if (app) {
    const guard = await ProviderGuard.load(SPOTIFY, 'Spotify', run.tag);
    const ask = spotifyPhotos(app, run);
    const photos = new Map<string, string | undefined>(); // answered in this run. undefined: there is none
    sources.set('spotify', {
      label: 'Spotify',
      guards: [guard],
      async lookUp(id) {
        if (!photos.has(id)) {
          const batch = [...new Set([id, ...expected.filter((other) => !photos.has(other))])].slice(0, PHOTOS_AT_ONCE);
          const result = await ask(batch);
          await guard.record(result, run.signal);
          if (result.kind !== 'found') return result;
          batch.forEach((asked) => photos.set(asked, result.value.get(asked)));
        }
        const url = photos.get(id);
        return url ? found({ url, what: 'photo' }) : notFound('no photo');
      },
    });
  }

  const archive = await ProviderGuard.load(COVER_ART, 'Cover Art Archive', run.tag);
  sources.set('coverart', {
    label: 'Cover Art Archive',
    guards: [run.musicbrainz, archive],
    async lookUp(mbid) {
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

/** Ask the sources that could have a better image than the stored one, in order, until one has. */
async function find(run: Run, sources: Sources, artist: Pictured): Promise<Answer> {
  const current = sourceOf(artist);
  const answer: Answer = { image: null, source: null, failures: [], unconfigured: false, withoutSpotify: false, gone: false };
  const names = worthAsking(current);
  for (const name of names) {
    const source = sources.get(name);
    const id = idFor(name, artist);
    if (!source) {
      if (name !== 'spotify') answer.unconfigured = true;
      else if (id) answer.withoutSpotify = true;
      continue;
    }
    if (!id) continue;
    const blocked = await blockedGuards(source, run.signal);
    if (blocked.length > 0) {
      blocked.forEach((guard) => guard.skip());
      answer.failures.push(`${source.label}: paused`);
      continue;
    }
    const result = await source.lookUp(id);
    if (result.kind === 'found') return { ...answer, image: result.value, source: name };
    if (failed(result)) answer.failures.push(`${source.label}: ${result.detail}`);
    else if (name === 'spotify' && current === 'spotify') {
      // The photo was taken down, so its address is dead or will be: what else is there?
      answer.gone = true;
      names.push('coverart');
    }
  }
  return answer;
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

export async function findImages(run: Run): Promise<{ found: number; without: number; guards: ProviderGuard[] }> {
  const did = { found: 0, without: 0 };
  const [key, app, artists] = await Promise.all([fanartKey(), spotifyApp(), prisma.artist.findMany({
    where: { AND: [run.artists, { OR: [{ mbid: { not: null } }, { spotifyId: { not: null } }] }] },
    orderBy: { id: 'asc' },
    select: { id: true, name: true, mbid: true, spotifyId: true, imageUrl: true, imageSource: true, imageCheckedAt: true },
  })]);
  const configured = new Set(RANKING.filter((name) => name === 'coverart' || (name === 'fanart' ? key : app)));
  const start = nowSec();
  const todo = artists.filter((artist) => needsLookup(artist, configured, start));
  if (todo.length === 0) return { ...did, guards: [] };

  const sources = await sourcesOf(run, key, app, todo.flatMap((artist) => idFor('spotify', artist) ?? []));
  for (const [n, artist] of todo.entries()) {
    run.progress('images', n, todo.length, did.found);
    const blocked = await Promise.all([...sources.values()].map((source) => blockedGuards(source, run.signal)));
    if (blocked.every((guards) => guards.length > 0)) {
      new Set(blocked.flat()).forEach((guard) => guard.skip(todo.length - n));
      break;
    }

    const answer = await find(run, sources, artist);
    for (const failure of answer.failures) console.warn(`${run.tag} Image of ${artist.name}: ${failure} (asked again next run)`);
    if (!answer.image && answer.failures.length === 0) did.without++;
    const data = toStore(answer, nowSec());
    if (!data) continue;
    // Its key was saved while this run was at work: the next one has it
    if (answer.withoutSpotify && (await spotifyApp())) data.imageCheckedAt = null;
    const { mbid, spotifyId, imageUrl } = artist;
    const stored = await store(run, artist, { mbid, spotifyId, imageUrl }, data);
    if (!stored || !answer.image) continue;
    did.found++;
    console.log(`${run.tag} Image of ${artist.name}: ${answer.image.url} (${answer.source}, ${answer.image.what})`);
  }
  return { ...did, guards: [...new Set([...sources.values()].flatMap(({ guards }) => guards))] };
}
