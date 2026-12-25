/**
 * MusicBrainz: who an artist is, which one they are on Spotify, and their releases. It allows one
 * request a second, and at times it turns away two of three (#157).
 */
import type { Alias, Named } from '@/lib/artistNames';
import { takeTurn } from './clock';
import { ask, askAgain, found, isObject, notFound, retryable, type Asker, type Lookup } from './lookup';

export const MUSICBRAINZ = 'musicbrainz';
const APART_MS = 1100;
/** Eight tries lose about one lookup in 25 while it is busy, three lose one in three. */
const TRIES = { attempts: 3, whenBusy: 8 };

/** `read` gets the JSON object it answered with. */
function get<T>(path: string, params: [string, string][], what: string, read: (body: any) => Lookup<T>, who: Asker): Promise<Lookup<T>> {
  const own = process.env.MUSICBRAINZ_URL; // the tests': it needs no pauses
  const url = new URL(`/ws/2/${path}`, own || 'https://musicbrainz.org');
  url.search = new URLSearchParams([...params, ['fmt', 'json']]).toString();
  return askAgain(async () => {
    await takeTurn(MUSICBRAINZ, own ? 0 : APART_MS, who.signal);
    return ask(url, 10, (body) => {
      if (!isObject(body)) throw new Error('not a JSON object');
      return read(body);
    }, {
      signal: who.signal,
      // A 404 without these words is a proxy's, or a wrong address: no answer about an artist
      explain: (status, body) => (status === 404 && body?.error === 'Not Found' ? notFound('MusicBrainz has no such entity (404)') : null),
    });
  }, `MusicBrainz, ${what}`, who, TRIES);
}

function listOf(body: any, key: string): any[] {
  if (!Array.isArray(body[key])) throw new Error(`no '${key}' list`);
  return body[key];
}

const MBID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isMbid = (text: unknown): text is string => typeof text === 'string' && MBID.test(text);

// -- by name ----------------------------------------------------------------------

/** What its search has found for a name. */
export interface Candidate extends Named {
  id: string;
  /** 0 to 100 */
  score: number;
  /** Which one of that name: "US metalcore band", or "metalcore, United States". */
  about: string | null;
}

/** "US metalcore band", as somebody there has put it, else what they play and where they are from. */
function aboutOf(a: any, genres: any): string | null {
  const [genre] = Array.isArray(genres) ? genres.filter((g) => typeof g?.name === 'string').sort((x, y) => y.count - x.count).map((g) => g.name as string) : [];
  const area = typeof a.area?.name === 'string' ? a.area.name : null;
  return String(a.disambiguation ?? '').trim() || [genre, area].filter(Boolean).join(', ') || null;
}

/** Of each language the one that is marked as the artist's: the others are spellings of it, and mistakes. */
const aliasesOf = (a: any): Alias[] => (a.aliases ? listOf(a, 'aliases') : []).map((alias: any) => {
  if (!isObject(alias) || !['string', 'undefined'].includes(typeof alias.name)) throw new Error('an alias without a name');
  const isTheirs = alias.type === 'Artist name' && alias.primary === true && typeof alias.locale === 'string';
  return { name: (alias.name as string | undefined) ?? '', language: isTheirs ? alias.locale as string : null };
});

function candidateOf(a: any): Candidate {
  if (!isMbid(a?.id)) throw new Error(`a candidate without a valid id: ${JSON.stringify(a?.id)}`);
  if (typeof a.name !== 'string') throw new Error('a candidate without a name');
  const score = typeof a.score === 'string' && /^\d+$/.test(a.score) ? Number(a.score) : a.score;
  if (!Number.isInteger(score)) throw new Error(`a candidate's score is ${JSON.stringify(score)}`);
  return { id: a.id, name: a.name, score, aliases: aliasesOf(a), about: aboutOf(a, a.tags) };
}

/** It writes typographic punctuation (Maple’s, Jay‐Z), the listings plain. */
const PLAIN: [RegExp, string][] = [[/[‘’‛′´`]/g, "'"], [/[“”„″]/g, '"'], [/[‐‑‒–—―−]/g, '-']];

/** 'Mötley  Crüe' → 'motley crue', 'Maple’s' → "maple's" */
export function normalizeName(name: string): string {
  const plain = PLAIN.reduce((text, [from, to]) => text.replace(from, to), name).normalize('NFKD').replace(/\p{Mn}/gu, '');
  return plain.toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ').trim().replace(/\s+/g, ' ');
}

const MIN_SCORE = 90;

/**
 * The one candidate with that name at the top score. An alias counts only when nobody has the name
 * itself. Two at the same score: no MBID is better than a wrong one.
 */
export function pickMatch(artist: string, candidates: Candidate[], byAlias = true): Lookup<string> {
  const wanted = normalizeName(artist);
  if (!wanted) return notFound('empty name');
  const good = candidates.filter((c) => c.score >= MIN_SCORE);
  let named = good.filter((c) => normalizeName(c.name) === wanted);
  if (named.length === 0 && byAlias) named = good.filter((c) => c.aliases.some((alias) => normalizeName(alias.name) === wanted));
  const top = (of: Candidate[]) => of.reduce((best, c) => (c.score > best.score ? c : best));
  if (named.length === 0) {
    const closest = candidates.length > 0 && top(candidates);
    return notFound(`${candidates.length} candidate(s), none named so with score >= ${MIN_SCORE}${closest ? `; closest: '${closest.name}' (score ${closest.score})` : ''}`);
  }
  const best = top(named);
  const others = named.filter((c) => c.score === best.score);
  return new Set(others.map((c) => c.id)).size > 1 ? notFound(`ambiguous: ${others.length} artists named so at score ${best.score}`) : found(best.id);
}

/** The MBID of the artist with that name. `byAlias`: also of one who only has it as another name. */
export async function mbidByName(artist: string, byAlias: boolean, who: Asker): Promise<Lookup<string>> {
  const query = `artist:"${artist.replace(/["\\]/g, '\\$&')}"`;
  return get('artist', [['query', query]], `'${artist}'`, (body) => pickMatch(artist, listOf(body, 'artists').map(candidateOf), byAlias), who);
}

/** Everybody that name may mean, also as another name of theirs: for a user to choose from. */
export function artistsNamed(name: string, who: Asker): Promise<Lookup<Candidate[]>> {
  const quoted = `"${name.replace(/["\\]/g, '\\$&')}"`;
  return get('artist', [['query', `artist:${quoted} OR alias:${quoted}`], ['limit', '25']], `everybody named '${name}'`, (body) => found(listOf(body, 'artists').map(candidateOf)), who);
}

// -- on Spotify -------------------------------------------------------------------

const ON_SPOTIFY = /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z]+\/)?artist\/([0-9A-Za-z]{22})(?![0-9A-Za-z])/;
/** The ID in an address, null if it isn't one of an artist there. */
function spotifyIdIn(address: unknown): string | null {
  if (typeof address !== 'string') throw new Error('a link without an address');
  return ON_SPOTIFY.exec(address)?.[1] ?? null;
}

/** So many Spotify IDs, or MBIDs, fit into one request. */
export const IDS_AT_ONCE = 100;
export const MBIDS_AT_ONCE = 50;

/** Whose they are: the MBIDs of each, only by links that are still good. One it doesn't know isn't in it. */
export async function artistsOnSpotify(spotifyIds: string[], who: Asker): Promise<Lookup<Map<string, string[]>>> {
  if (spotifyIds.length > IDS_AT_ONCE) throw new Error(`${spotifyIds.length} IDs in one request`);
  if (spotifyIds.length === 0) return found(new Map());
  const links = spotifyIds.map((id): [string, string] => ['resource', `https://open.spotify.com/artist/${id}`]);
  const result = await get('url', [...links, ['inc', 'artist-rels']], `${links.length} links`, (body) => {
    const artists = new Map<string, string[]>();
    for (const url of 'resource' in body ? [body] : listOf(body, 'urls')) { // one link comes alone
      const id = spotifyIdIn(url.resource);
      const owners = listOf(url, 'relations').filter((r) => r.artist && !r.ended).map((r) => {
        if (!isMbid(r.artist.id)) throw new Error('a link of nobody');
        return r.artist.id as string;
      });
      if (id && owners.length > 0) artists.set(id, owners);
    }
    return found(artists);
  }, who);
  return result.kind === 'not_found' ? found(new Map()) : result;
}

/**
 * The Spotify IDs of these artists, by MBID, in two requests. One that isn't in it may have a link
 * all the same, that the search doesn't know yet: spotifyIdOf() tells.
 */
export async function spotifyIdsOf(mbids: string[], who: Asker): Promise<Lookup<Map<string, string>>> {
  if (mbids.length > MBIDS_AT_ONCE) throw new Error(`${mbids.length} MBIDs in one request`);
  const query = `targetid:(${mbids.join(' OR ')}) AND url:*open.spotify.com*`;
  const ids = await get('url', [['query', query], ['limit', '100']], `links of ${mbids.length} artists`,
    (body) => found([...new Set(listOf(body, 'urls').flatMap((url) => spotifyIdIn(url?.resource) ?? []))]), who);
  if (ids.kind !== 'found') return ids;
  const artists = await artistsOnSpotify(ids.value, who); // the search doesn't say that a link has ended
  if (artists.kind !== 'found') return artists;
  const good = new Map<string, string>();
  for (const id of ids.value) {
    for (const mbid of artists.value.get(id) ?? []) if (mbids.includes(mbid) && !good.has(mbid)) good.set(mbid, id);
  }
  return found(good);
}

/** The first of the artist's links to Spotify that is still good. */
export function spotifyIdOf(mbid: string, who: Asker): Promise<Lookup<string>> {
  return get(`artist/${mbid}`, [['inc', 'url-rels']], `links of ${mbid}`, (body) => {
    const relations = listOf(body, 'relations');
    for (const { url, ended } of relations) {
      const id = spotifyIdIn(url?.resource ?? '');
      if (id && !ended) return found(id);
    }
    return notFound(`${relations.length} link(s), none to an artist on Spotify`);
  }, who);
}

// -- about them ---------------------------------------------------------------------

export interface Profile extends Named {
  /** Their official sites, the first one first. */
  sites: string[];
  about: Candidate['about'];
}

export function profileOf(mbid: string, who: Asker): Promise<Lookup<Profile>> {
  return get(`artist/${mbid}`, [['inc', 'url-rels+genres+aliases']], `profile of ${mbid}`, (body) => {
    const sites = listOf(body, 'relations').filter((r) => r.type === 'official homepage' && !r.ended && typeof r.url?.resource === 'string').map((r) => r.url.resource as string);
    if (typeof body.name !== 'string' || !body.name) throw new Error('an artist without a name');
    return found({ name: body.name, aliases: aliasesOf(body), sites, about: aboutOf(body, listOf(body, 'genres')) });
  }, who);
}

// -- releases ---------------------------------------------------------------------

const PAGE = 100; // its maximum
const ENOUGH_PAGES = 5;
const COVERS = 3;

/**
 * How well a release's cover stands for the artist: their own before a split with another band, an
 * official one before a bootleg, a studio album before an EP, a single, a live album or a
 * compilation; then the newest.
 */
function coverRank(release: any): (string | number)[] {
  const group = release['release-group'] ?? {};
  const kind = ({ Album: 3, EP: 2, Single: 1 } as Record<string, number>)[group['primary-type']] ?? 0;
  return [
    release['artist-credit']?.length === 1 ? 1 : 0,
    [null, undefined, 'Official'].includes(release.status) ? 1 : 0,
    group['secondary-types']?.length ? 0 : kind,
    String(release.date ?? ''),
    release.id,
  ];
}

function byRank(a: any, b: any): number {
  const [x, y] = [coverRank(a), coverRank(b)];
  const i = x.findIndex((value, k) => value !== y[k]);
  return i < 0 ? 0 : x[i] > y[i] ? -1 : 1;
}

/** The artist's releases whose front cover the Cover Art Archive has, the best first: a few, should it lack one after all. */
export async function releasesWithCover(mbid: string, who: Asker): Promise<Lookup<string[]>> {
  const covers: any[] = [];
  for (let offset = 0, pages = 1; ; pages++) {
    const page = await get('release', [['artist', mbid], ['inc', 'release-groups artist-credits'], ['limit', `${PAGE}`], ['offset', `${offset}`]], `releases of ${mbid}`, (body) => {
      const releases = listOf(body, 'releases');
      const count: unknown = body['release-count'];
      if (!Number.isInteger(count)) throw new Error('no count of the releases');
      for (const r of releases) {
        if (!isMbid(r?.id)) throw new Error('a release without a valid id');
        if (typeof r['cover-art-archive']?.front !== 'boolean') throw new Error(`release ${r.id} doesn't say whether it has a front cover`);
      }
      return found({ releases, count: count as number });
    }, who);
    if (page.kind !== 'found') return page;
    const { releases, count } = page.value;
    covers.push(...releases.filter((r) => r['cover-art-archive'].front));
    offset += releases.length;
    if (offset >= count || (covers.length > 0 && pages >= ENOUGH_PAGES)) {
      return covers.length > 0 ? found(covers.sort(byRank).slice(0, COVERS).map((r) => r.id)) : notFound(`${count} release(s), none with a front cover`);
    }
    if (releases.length === 0) return retryable(`an empty page at ${offset} of ${count} releases`);
  }
}
