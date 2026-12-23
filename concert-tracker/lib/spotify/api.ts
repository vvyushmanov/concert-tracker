/**
 * The few calls of Spotify's API this app makes (#165), docs/SPOTIFY.md. Server only.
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
  /** The track's first artist, as Last.fm counts. */
  artistName: string;
  artistId: string | null;
}

/** How many plays Spotify remembers. */
export const REMEMBERED = 50;
/** A file on the user's own device has no ID. */
const LOCAL_FILE = 'local';

const TIMEOUT_MS = 15_000;
// Other addresses for the tests' server only.
const accounts = () => process.env.SPOTIFY_ACCOUNTS_URL || 'https://accounts.spotify.com';
const api = () => process.env.SPOTIFY_API_URL || 'https://api.spotify.com';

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

const token = (app: SpotifyApp, form: Record<string, string>) =>
  ask<Tokens>(`${accounts()}/api/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}` },
    body: new URLSearchParams(form),
  }, (body) => {
    const access = text(body?.access_token);
    return access ? { access, refresh: text(body?.refresh_token), scopes: text(body?.scope) ?? '' } : null;
  });

/** Where the user allows it. They always see the page: a login that is waved through may not start the 180 days anew. */
export const authorizeUrl = (app: SpotifyApp, scopes: string, redirectUri: string, state: string) =>
  `${accounts()}/authorize?${new URLSearchParams({ client_id: app.clientId, response_type: 'code', redirect_uri: redirectUri, scope: scopes, state, show_dialog: 'true' })}`;

export const exchangeCode = (app: SpotifyApp, code: string, redirectUri: string) =>
  token(app, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });

/** A new access token. It lasts an hour, longer than any use of it here. */
export const refreshTokens = (app: SpotifyApp, refresh: string) => token(app, { grant_type: 'refresh_token', refresh_token: refresh });

const get = <T>(access: string, path: string, read: (body: Body) => T | null) =>
  ask(`${api()}/v1/${path}`, { headers: { Authorization: `Bearer ${access}` } }, read);

/** The name on the user's profile, so that they see which account it is. */
export const profileName = (access: string) => get(access, 'me', (body) => text(body?.display_name) ?? text(body?.id));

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
