/**
 * The calls of Spotify's API this app makes (#165), docs/SPOTIFY.md. Server only.
 * Never log a token, a code or the client secret.
 */

export type SpotifyAnswer<T> =
  | { kind: 'ok'; value: T }
  /** No answer this time: too many requests, an error on their side, a timeout, a reply we can't read. */
  | { kind: 'retry'; detail: string; afterSeconds?: number }
  /** They say no, and will say it again in an hour: the app's key, the user's place on its list, or the endpoint is gone. */
  | { kind: 'refused'; detail: string }
  /** The connection is over: only the user can make a new one. A wrong client ID looks the same. */
  | { kind: 'ended'; detail: string };

export interface SpotifyApp {
  clientId: string;
  clientSecret: string;
}

export interface Tokens {
  access: string;
  /** Only when it is a new one: the old one stops working then. */
  refresh: string | null;
  scopes: string;
}

/** One play, as the API and the history file both have it. */
export interface PlayRecord {
  /** Unix seconds. */
  playedAt: number;
  trackId: string;
  /** The track's first artist. */
  artistName: string;
  artistId: string | null;
}

/** How many plays Spotify remembers. */
export const REMEMBERED = 50;
/** A file on the user's own device has no ID. */
const LOCAL_FILE = 'local';

const TIMEOUT_MS = 15_000;
// Other addresses for the tests' server only.
export const accountsUrl = () => process.env.SPOTIFY_ACCOUNTS_URL || 'https://accounts.spotify.com';
export const apiUrl = () => process.env.SPOTIFY_API_URL || 'https://api.spotify.com';

function retryAfter(header: string | null): number | undefined {
  const seconds = header ? Number(header) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(Math.min(seconds, 86_400)) : undefined;
}

type Body = Record<string, any> | null;

async function ask<T>(url: string, init: RequestInit, read: (body: Body) => T | null): Promise<SpotifyAnswer<T>> {
  try {
    const r = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = (await r.json().catch(() => null)) as Body;
    if (r.ok) {
      const value = read(body);
      return value === null ? { kind: 'retry', detail: `HTTP ${r.status} without the expected data` } : { kind: 'ok', value };
    }
    // The login server's error is a word, the API's is an object with a sentence.
    const error = body?.error;
    const said = typeof error === 'string' ? error : error?.reason ?? error?.message;
    const detail = `HTTP ${r.status}${typeof said === 'string' ? ` (${said.slice(0, 120)})` : ''}`;
    if (error === 'invalid_grant') return { kind: 'ended', detail };
    if (error === 'invalid_client' || [403, 404, 410].includes(r.status)) return { kind: 'refused', detail };
    return { kind: 'retry', detail, afterSeconds: retryAfter(r.headers.get('retry-after')) };
  } catch (e) {
    return { kind: 'retry', detail: e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'connection error' };
  }
}

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** How this server's app shows who it is. */
export const basicAuth = (app: SpotifyApp) => ({ Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}` });

const token = (app: SpotifyApp, form: Record<string, string>) =>
  ask<Tokens>(`${accountsUrl()}/api/token`, {
    method: 'POST',
    headers: basicAuth(app),
    body: new URLSearchParams(form),
  }, (body) => {
    const access = text(body?.access_token);
    return access ? { access, refresh: text(body?.refresh_token), scopes: text(body?.scope) ?? '' } : null;
  });

/**
 * Where the user allows it. `ask`: they see the page also when they have allowed it before: a login that
 * is waved through may not start the 180 days anew. No PKCE: Spotify has it for apps without a secret.
 */
export const authorizeUrl = (app: SpotifyApp, scopes: string, redirectUri: string, state: string, ask: boolean) =>
  `${accountsUrl()}/authorize?${new URLSearchParams({ client_id: app.clientId, response_type: 'code', redirect_uri: redirectUri, scope: scopes, state, show_dialog: String(ask) })}`;

export const exchangeCode = (app: SpotifyApp, code: string, redirectUri: string) =>
  token(app, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });

/** A new access token. It lasts an hour, longer than any use of it here. */
export const refreshTokens = (app: SpotifyApp, refresh: string) => token(app, { grant_type: 'refresh_token', refresh_token: refresh });

const get = <T>(access: string, path: string, read: (body: Body) => T | null) =>
  ask(`${apiUrl()}/v1/${path}`, { headers: { Authorization: `Bearer ${access}` } }, read);

/** Whose account it is. The name is for them to see; `accountId` never changes, and is what Spotify wants accounts linked by, not `id` (#196). */
export const profile = (access: string) =>
  get(access, 'me', (body) => {
    const accountId = text(body?.account_id);
    return accountId ? { accountId, name: text(body?.display_name) ?? text(body?.id) ?? 'Spotify' } : null;
  });

/** Null: not a play we can read. */
export function readPlay(item: any): PlayRecord | null {
  const at = Date.parse(item?.played_at);
  const artist = item?.track?.artists?.[0];
  const name = text(artist?.name)?.trim();
  if (!Number.isFinite(at) || !name) return null;
  return { playedAt: Math.floor(at / 1000), trackId: text(item.track.id) ?? LOCAL_FILE, artistName: name.slice(0, 255), artistId: text(artist.id) };
}

export interface RecentPlays {
  plays: PlayRecord[];
  /** The list is as long as it gets: there may have been more before it. */
  full: boolean;
}

/** The last plays, at most 50. Asked without a cursor: a second look at the same plays costs nothing and shows a hole. */
export const recentPlays = (access: string) =>
  get<RecentPlays>(access, `me/player/recently-played?limit=${REMEMBERED}`, (body) => {
    if (!Array.isArray(body?.items)) return null;
    const plays = body.items.map(readPlay).filter((p): p is PlayRecord => p !== null);
    // Plays, and not one of them readable: they have changed the format.
    return body.items.length > 0 && plays.length === 0 ? null : { plays, full: body.items.length >= REMEMBERED };
  });

// -- artists (#179) ---------------------------------------------------------------

export interface SpotifyArtist {
  id: string;
  name: string;
  image: string | null;
}
export interface Playlist {
  id: string;
  name: string;
  songs: number;
}
/** One page of a list. `next`: what to ask for the page after it; null: this was the last one. */
export interface Page<T> {
  items: T[];
  next: string | null;
  total: number | null;
}

const PAGE = 50;

/** Null for what has no ID: a file of the user's own, an episode, a song Spotify has taken down. */
export function readArtist(artist: any): SpotifyArtist | null {
  const id = text(artist?.id);
  const name = text(artist?.name)?.trim();
  if (!id || !name) return null;
  // The smallest one that is large enough for a list
  const images: { url?: unknown; width?: unknown }[] = Array.isArray(artist.images) ? artist.images : [];
  const small = [...images].reverse().find((i) => Number(i?.width) >= 100) ?? images[0];
  return { id, name: name.slice(0, 255), image: text(small?.url) };
}

/** A list with an offset. `read`: the artist of one entry; one without is left out. */
const list = (access: string, path: string, offset: number, size: number, read: (item: any) => any) =>
  get<Page<SpotifyArtist>>(access, `${path}${path.includes('?') ? '&' : '?'}limit=${size}&offset=${offset}`, (body) => {
    if (!Array.isArray(body?.items)) return null;
    const items = body.items.map((item) => readArtist(read(item))).filter((a): a is SpotifyArtist => a !== null);
    return { items, next: body.next ? String(offset + size) : null, total: Number.isInteger(body.total) ? body.total : null };
  });

export const followedArtists = (access: string, after: string | null) =>
  get<Page<SpotifyArtist>>(access, `me/following?type=artist&limit=${PAGE}${after ? `&after=${encodeURIComponent(after)}` : ''}`, (body) => {
    const { items, next, cursors, total } = body?.artists ?? {};
    if (!Array.isArray(items)) return null;
    const artists = items.map(readArtist).filter((a): a is SpotifyArtist => a !== null);
    return { items: artists, next: next ? text(cursors?.after) : null, total: Number.isInteger(total) ? total : null };
  });
export const topArtists = (access: string, range: string, offset: number) => list(access, `me/top/artists?time_range=${range}`, offset, PAGE, (artist) => artist);
/** A song or an album counts for its first artist, as a play does. */
export const likedSongs = (access: string, offset: number) => list(access, 'me/tracks', offset, PAGE, (item) => item?.track?.artists?.[0]);
export const savedAlbums = (access: string, offset: number) => list(access, 'me/albums', offset, PAGE, (item) => item?.album?.artists?.[0]);
export const playlistSongs = (access: string, id: string, offset: number) => list(access, `playlists/${id}/items`, offset, 100, (entry) => (entry?.item ?? entry?.track)?.artists?.[0]);

export const myPlaylists = (access: string, offset: number) =>
  get<Page<Playlist>>(access, `me/playlists?limit=${PAGE}&offset=${offset}`, (body) => {
    if (!Array.isArray(body?.items)) return null;
    const items = body.items.flatMap((p: any) => (text(p?.id) ? [{ id: p.id, name: text(p.name) ?? 'Playlist', songs: Number((p.items ?? p.tracks)?.total) || 0 }] : []));
    return { items, next: body.next ? String(offset + PAGE) : null, total: Number.isInteger(body.total) ? body.total : null };
  });

/** How many artists one request can follow. */
export const FOLLOW_AT_ONCE = 40;
export const followOnSpotify = (access: string, ids: string[]) =>
  ask(`${apiUrl()}/v1/me/library?${new URLSearchParams({ uris: ids.map((id) => `spotify:artist:${id}`).join(',') })}`, { method: 'PUT', headers: { Authorization: `Bearer ${access}` } }, () => true);

/** What Spotify calls each artist, by the ID asked for. At most 50 at once; one it doesn't have any more isn't in it. */
export const artistNames = (access: string, ids: string[]) =>
  get<Map<string, string>>(access, `artists?ids=${ids.join(',')}`, (body) => {
    if (!Array.isArray(body?.artists) || body.artists.length !== ids.length) return null;
    // In the order asked: one that was merged comes back with another ID
    return new Map(body.artists.flatMap((entry: any, i: number) => {
      const artist = readArtist(entry);
      return artist ? [[ids[i], artist.name] as const] : [];
    }));
  });

/** The first artist of each song, by the song's ID. At most 50 at once; one Spotify doesn't have any more isn't in it. */
export const songArtists = (access: string, ids: string[]) =>
  get<Map<string, SpotifyArtist>>(access, `tracks?ids=${ids.join(',')}`, (body) => {
    if (!Array.isArray(body?.tracks)) return null;
    // In the order asked: a song that was replaced comes back with another ID
    return new Map(body.tracks.flatMap((track: any, i: number) => {
      const artist = readArtist(track?.artists?.[0]);
      return artist ? [[ids[i], artist] as const] : [];
    }));
  });

// -- playlists (#182) -------------------------------------------------------------

export interface Track {
  id: string;
  name: string;
  /** Spotify's IDs of everybody on it. */
  artists: string[];
}

/** A search gives ten at most. */
export const searchTracks = (access: string, q: string, offset = 0) =>
  get<Track[]>(access, `search?${new URLSearchParams({ q: q.slice(0, 250), type: 'track', limit: '10', offset: String(offset) })}`, (body) => {
    if (!Array.isArray(body?.tracks?.items)) return null;
    return body.tracks.items.flatMap((track: any) => (text(track?.id) && text(track.name) && Array.isArray(track.artists)
      ? [{ id: track.id, name: track.name, artists: track.artists.map((artist: any) => text(artist?.id)).filter((id: string | null): id is string => id !== null) }] : []));
  });

const send = <T>(access: string, method: 'POST' | 'PUT', path: string, body: object, read: (body: Body) => T | null) =>
  ask(`${apiUrl()}/v1/${path}`, { method, headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, read);

/** A new private one, empty. Its ID. */
export const createPlaylist = (access: string, name: string, description: string) => send(access, 'POST', 'me/playlists', { name, description, public: false }, (body) => text(body?.id));
/** These songs instead of what is in it, a hundred at most. */
export const fillPlaylist = (access: string, id: string, tracks: string[]) =>
  send(access, 'PUT', `playlists/${id}/items`, { uris: tracks.map((track) => `spotify:track:${track}`) }, () => true);
/** False: the user has deleted it. Spotify keeps it, without them. */
export const hasPlaylist = (access: string, id: string) =>
  get(access, `me/library/contains?${new URLSearchParams({ uris: `spotify:playlist:${id}` })}`, (body) => (typeof (body as unknown as unknown[])?.[0] === 'boolean' ? { there: (body as unknown as boolean[])[0] } : null));
