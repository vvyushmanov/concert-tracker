/**
 * A stand-in for Spotify: what lib/spotify/api.ts calls, and no more; and for the other providers. The database test starts
 * it itself; the UI tests run it as a server next to the app (playwright.config.ts):
 *
 *   npx tsx tests/fake-spotify.ts 3121
 *
 * GET  /authorize               the page where a person agrees, or doesn't. They say who they are
 * POST /musicbrainz {name, mbid}  an artist it knows, for the UI tests; mbid null: it doesn't answer before it is told again
 * POST /musicbrainz {name, artists}  or everybody it finds by that name, with their fields there; null as above
 * POST /account {name, refused?, ...}  what that person has there: the fields of Account from `plays` to `scopes`; `names`: what it calls artists, by their ID; not one of the app's people
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';

/** Where the app asks its providers. This server answers for all of them, as if it knew next to nobody. */
export const PROVIDER_URLS = ['SPOTIFY_API_URL', 'SPOTIFY_ACCOUNTS_URL', 'SETLISTFM_API_URL', 'NOMINATIM_URL', 'MUSICBRAINZ_URL', 'FANART_URL', 'ARCHIVE_ORG_URL'];

export const FAKE_APP = { clientId: 'fake-client', clientSecret: 'fake-secret' };

export interface FakePlay {
  artist: string;
  /** Unix seconds. */
  at: number;
  track?: string;
  with?: string;
}
export interface FakeAnswer {
  status: number;
  body?: unknown;
  retryAfter?: number;
}

class Account {
  plays: FakePlay[] = [];
  /** Artists by name: whom they follow, listen to most, whose songs and albums they have saved (one entry each). */
  follows: string[] = [];
  top: string[] = [];
  /** Of the last 4 weeks and of the last year, if those are other lists than the half year has. */
  topMonth: string[] | null = null;
  topYear: string[] | null = null;
  liked: string[] = [];
  albums: string[] = [];
  playlists: { id: string; name: string; songs: string[] }[] = [];
  /** Playlists the app made (#182), and the tracks put into them. */
  made: { id: string; name: string; public: boolean; tracks: string[]; gone: boolean }[] = [];
  scopes = 'user-read-recently-played user-follow-read user-top-read user-library-read playlist-read-private playlist-read-collaborative user-follow-modify playlist-modify-private';
  /** How the next requests are answered, one each; then it works again. */
  answers: Record<'token' | 'me' | 'recent' | 'library', FakeAnswer[]> = { token: [], me: [], recent: [], library: [] };
  /** The one refresh token that works; null: the user has taken the permission back. */
  refresh: string | null = null;
  /** A new refresh token with every access token. */
  rotates = false;
  tokens = 0;
  constructor(readonly name: string) {}
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export class FakeSpotify {
  accounts = new Map<string, Account>();
  /** Artists somebody may follow here, by their ID: else the ID is their name. */
  names = new Map<string, string>();
  /** What the search finds, in Spotify's order: 'Artist: Song'. */
  catalog: string[] = [];
  /** Whose a song is, by its ID. */
  songs = new Map<string, string>();
  /** Whom MusicBrainz knows (UI tests), by the name that is searched for. null: it takes its time. */
  musicbrainz = new Map<string, { id: string; name: string }[] | null>();
  /** What else happens while a request is answered. */
  meanwhile: ((path: string) => Promise<unknown>) | null = null;
  calls: string[] = [];
  private server: Server;

  constructor() {
    this.server = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/authorize') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end(this.page(url));
      while (this.musicbrainz.get(searched(url)) === null && !res.destroyed) await new Promise((r) => setTimeout(r, 50));
      const { status, body, retryAfter } = this.answer(url, raw, req.headers.authorization ?? '');
      await this.meanwhile?.(url.pathname);
      res.writeHead(status, { 'Content-Type': 'application/json', ...(retryAfter && { 'Retry-After': String(retryAfter) }) }).end(JSON.stringify(body ?? null));
    });
  }

  listen(port = 0): Promise<string> {
    return new Promise((resolve) => this.server.listen(port, 'localhost', () => resolve(`http://localhost:${(this.server.address() as { port: number }).port}`)));
  }
  /** Listen, and be every provider of this process. */
  async playAll() {
    const url = await this.listen();
    for (const name of PROVIDER_URLS) process.env[name] = url;
  }
  close = () => this.server.close();

  account(name: string): Account {
    const known = this.accounts.get(name) ?? new Account(name);
    this.accounts.set(name, known);
    return known;
  }

  private page(url: URL): string {
    const q = (name: string) => escape(url.searchParams.get(name) ?? '');
    if (q('client_id') !== FAKE_APP.clientId) return 'INVALID_CLIENT: Invalid client';
    const back = (fields: string, label: string) => `<form action="${q('redirect_uri')}"><input type="hidden" name="state" value="${q('state')}">${fields}<button>${label}</button></form>`;
    return `<!doctype html><html lang="en"><title>Spotify</title><h1>Allow ${q('scope')}?</h1>
      ${back('<label>Account <input name="code"></label>', 'Agree')}${back('<input type="hidden" name="error" value="access_denied">', 'Cancel')}</html>`;
  }

  /** Asked for by their IDs. And how the next of these requests are answered, one each; then it works again. */
  asked: string[] = [];
  artistAnswers: FakeAnswer[] = [];
  private artists(url: URL) {
    const ids = url.searchParams.get('ids')!.split(',');
    this.asked.push(...ids);
    return ids.map((id) => ({ id, name: this.names.get(id) ?? id, images: [] }));
  }

  private answer(url: URL, raw: string, authorization: string): FakeAnswer {
    if (url.pathname === '/') return { status: 200, body: 'ready' };
    // The UI tests' setlist.fm, too: it knows nobody
    if (url.pathname.startsWith('/rest/1.0/')) return { status: 404, body: { code: 404, status: 'Not Found', message: 'not found' } };
    // And their MusicBrainz: nobody's releases, and no links
    if (url.pathname.startsWith('/ws/2/')) {
      const all = [...this.musicbrainz.values()].flatMap((artists) => artists ?? []);
      const mbid = url.pathname.split('/')[4];
      if (mbid) {
        const one = all.find((a) => a.id === mbid);
        return one ? { status: 200, body: { relations: [], genres: [], aliases: [], ...one } } : { status: 404, body: { error: 'Not Found' } };
      }
      const artists = (this.musicbrainz.get(searched(url)) ?? []).map((a) => ({ score: 100, ...a }));
      if (url.searchParams.has('resource')) return { status: 404, body: { error: 'Not Found' } };
      return { status: 200, body: { artists, urls: [], relations: [], releases: [], 'release-count': 0 } };
    }
    if (url.pathname === '/musicbrainz') {
      const { name, mbid, artists = mbid && [{ id: mbid, name }] } = JSON.parse(raw);
      this.musicbrainz.set(name, artists);
      return { status: 200 };
    }
    // And their Nominatim: it knows Lisbon
    if (url.pathname === '/search') {
      const lisbon = { lat: '38.7077507', lon: '-9.1365919', name: 'Lisbon', addresstype: 'city', address: { state: 'Lisbon', country: 'Portugal' } };
      return { status: 200, body: /^lisbon/i.test(url.searchParams.get('q') ?? '') ? [lisbon] : [] };
    }
    if (url.pathname === '/account') {
      const { name, refused, catalog, names, ...has } = JSON.parse(raw);
      Object.assign(this.account(name), { plays: [] }, has);
      for (const [id, called] of Object.entries<string>(names ?? {})) this.names.set(id, called);
      if (catalog) this.catalog.push(...catalog);
      if (refused) this.account(name).answers.me.push({ status: 403, body: { error: { status: 403, message: 'User not registered' } } });
      return { status: 200 };
    }
    if (url.pathname === '/api/token') return this.token(new URLSearchParams(raw), authorization);
    if (url.pathname === '/v1/artists') return this.artistAnswers.shift() ?? { status: 200, body: { artists: this.artists(url) } };
    const name = /^Bearer access:(.+):\d+$/.exec(authorization)?.[1];
    const account = name === undefined ? undefined : this.accounts.get(name);
    if (!account) return { status: 401, body: { error: { status: 401, message: 'Invalid access token' } } };
    this.calls.push(`${url.pathname}${url.search}`);
    if (url.pathname === '/v1/me') return account.answers.me.shift() ?? { status: 200, body: { id: `id-${name}`, account_id: `acc-${name}`, display_name: name } };
    if (url.pathname === '/v1/me/player/recently-played') {
      const newest = [...account.plays].sort((a, b) => b.at - a.at).slice(0, Number(url.searchParams.get('limit') ?? 20));
      return account.answers.recent.shift() ?? { status: 200, body: { items: newest.map(played), next: null, cursors: null } };
    }
    if (url.pathname === '/v1/tracks') {
      const tracks = url.searchParams.get('ids')!.split(',').map((id) => (this.songs.has(id) ? { id, name: 'a song', artists: [artistOf(this.songs.get(id)!)] } : null));
      return account.answers.library.shift() ?? { status: 200, body: { tracks } };
    }
    return this.playlist(account, url, raw) ?? this.library(account, url) ?? { status: 404, body: { error: { status: 404, message: 'Service not found' } } };
  }

  /** The search, and what a playlist is made with. */
  private playlist(account: Account, url: URL, raw: string): FakeAnswer | null {
    if (url.pathname === '/v1/search') {
      const wanted = (field: string) => new RegExp(`${field}:"([^"]*)"`).exec(url.searchParams.get('q')!)?.[1].toLowerCase();
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const items = this.catalog.map((entry) => entry.split(': ')).filter(([artist, song]) => artist.toLowerCase().includes(wanted('artist') ?? '') && song.toLowerCase().replaceAll('’', "'").includes(wanted('track') ?? ''))
        .map(([artist, song]) => ({ id: idOf(`${artist}: ${song}`), name: song, artists: [artistOf(artist)] }));
      return account.answers.library.shift() ?? { status: 200, body: { tracks: { items: items.slice(offset, offset + 10), total: items.length } } };
    }
    const item = /^\/v1\/playlists\/([^/]+)\/items$/.exec(url.pathname);
    const mine = account.made.find(({ id }) => id === item?.[1]);
    const contains = url.pathname === '/v1/me/library/contains';
    if (!contains && !mine && !(url.pathname === '/v1/me/playlists' && raw)) return null;
    const trouble = account.answers.library.shift();
    if (trouble) return trouble;
    if (contains) return { status: 200, body: url.searchParams.get('uris')!.split(',').map((uri) => account.made.some(({ id, gone }) => uri === `spotify:playlist:${id}` && !gone)) };
    if (!account.scopes.split(' ').includes('playlist-modify-private')) return { status: 403, body: { error: { status: 403, message: 'Insufficient client scope' } } };
    if (mine) {
      mine.tracks = JSON.parse(raw).uris.map((uri: string) => uri.replace('spotify:track:', ''));
      return { status: 200, body: { snapshot_id: 'x' } };
    }
    const { name, public: open } = JSON.parse(raw);
    account.made.push({ id: `made${account.made.length}${idOf(account.name)}`.slice(0, 22), name, public: open, tracks: [], gone: false });
    return { status: 201, body: { id: account.made.at(-1)!.id } };
  }

  /** Their artists, songs, albums and playlists. */
  private library(account: Account, url: URL): FakeAnswer | null {
    const path = url.pathname.replace('/v1/me/', '');
    const limit = Number(url.searchParams.get('limit') ?? 20);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const page = <T>(all: T[], as: (item: T) => unknown) => ({
      items: all.slice(offset, offset + limit).map(as), total: all.length, offset, limit, next: offset + limit < all.length ? `${url.origin}${url.pathname}?offset=${offset + limit}` : null,
    });
    const song = (name: string) => ({ added_at: '2026-01-01T00:00:00Z', track: { id: idOf(`${name} song`), name: 'a song', artists: [artistOf(name), artistOf('A Guest')] } });
    const from = (scope: string, body: () => unknown): FakeAnswer =>
      account.answers.library.shift() ?? (account.scopes.split(' ').includes(scope) ? { status: 200, body: body() } : { status: 403, body: { error: { status: 403, message: 'Insufficient client scope' } } });
    if (path === 'following') {
      return from('user-follow-read', () => {
        const start = url.searchParams.has('after') ? account.follows.findIndex((name) => idOf(name) === url.searchParams.get('after')) + 1 : 0;
        const items = account.follows.slice(start, start + limit).map(artistOf);
        const more = start + limit < account.follows.length;
        return { artists: { items, total: account.follows.length, limit, next: more ? 'more' : null, cursors: { after: more ? items.at(-1)!.id : null } } };
      });
    }
    if (path === 'library') {
      return from('user-follow-modify', () => {
        for (const uri of url.searchParams.get('uris')!.split(',')) account.follows.push(this.names.get(uri.replace('spotify:artist:', '')) ?? uri);
        return null;
      });
    }
    if (path === 'top/artists') return from('user-top-read', () => page({ short_term: account.topMonth, long_term: account.topYear }[url.searchParams.get('time_range') ?? ''] ?? account.top, artistOf));
    if (path === 'tracks') return from('user-library-read', () => page(account.liked, song));
    if (path === 'albums') return from('user-library-read', () => page(account.albums, (name) => ({ album: { id: idOf(`${name} album`), name: 'an album', artists: [artistOf(name)] } })));
    if (path === 'playlists') return from('playlist-read-private', () => page(account.playlists, ({ id, name, songs }) => ({ id, name, items: { total: songs.length } })));
    const playlist = account.playlists.find(({ id }) => url.pathname === `/v1/playlists/${id}/items`);
    return playlist ? from('playlist-read-private', () => page(playlist.songs, (name) => ({ item: song(name).track }))) : null;
  }

  private token(form: URLSearchParams, authorization: string): FakeAnswer {
    if (form.get('grant_type') === 'client_credentials') return { status: 200, body: { access_token: 'the app', token_type: 'Bearer', expires_in: 3600 } };
    this.calls.push(form.get('grant_type') ?? '?');
    const no = (error: string) => ({ status: 400, body: { error, error_description: error } });
    const [id, secret] = Buffer.from(authorization.replace('Basic ', ''), 'base64').toString().split(':');
    // As the real one does: a client it doesn't know is told about the token.
    if (id !== FAKE_APP.clientId) return no('invalid_grant');
    if (secret !== FAKE_APP.clientSecret) return no('invalid_client');
    const first = form.get('grant_type') === 'authorization_code';
    const name = first ? form.get('code')! : /^refresh:(.+):\d+$/.exec(form.get('refresh_token') ?? '')?.[1];
    if (!name) return no('invalid_grant');
    const account = this.account(name);
    const answer = account.answers.token.shift();
    if (answer) return answer;
    if (!first && account.refresh !== form.get('refresh_token')) return no('invalid_grant');
    account.tokens++;
    const fresh = first || account.rotates;
    if (fresh) account.refresh = `refresh:${name}:${account.tokens}`;
    return { status: 200, body: { access_token: `access:${name}:${account.tokens}`, token_type: 'Bearer', expires_in: 3600, scope: account.scopes, ...(fresh && { refresh_token: account.refresh }) } };
  }
}

/** The name MusicBrainz is asked for. */
const searched = (url: URL) => /^artist:"(.*?)"(?: OR alias:.*)?$/.exec(url.searchParams.get('query') ?? '')?.[1] ?? '';
/** ux/seed.ts makes them the same way. */
export const idOf = (name: string) => createHash('sha1').update(name).digest('hex').slice(0, 22);
const artistOf = (name: string) => ({ id: idOf(name), name, images: [], type: 'artist' });
const played = ({ artist, at, track = 'a song', with: guest }: FakePlay) => ({
  played_at: new Date(at * 1000 + 123).toISOString(),
  context: null,
  track: { id: idOf(`${artist} ${track}`), name: track, artists: [artist, ...(guest ? [guest] : [])].map(artistOf) },
});

if (process.argv[1]?.endsWith('fake-spotify.ts')) {
  void new FakeSpotify().listen(Number(process.argv[2])).then((at) => console.log(`fake Spotify at ${at}`));
}
