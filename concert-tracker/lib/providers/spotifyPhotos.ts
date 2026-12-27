/**
 * What Spotify says about artists, by their exact ID, 50 at once: their photos (#181) and names (#394).
 *
 * With the app's own key (docs/SPOTIFY.md): these requests are for no user, and need none to be
 * connected. What is asked for a user is in lib/spotify/.
 */
import { accountsUrl, apiUrl, basicAuth, type SpotifyApp } from '@/lib/spotify/api';
import { clock, takeTurn } from './clock';
import { ask, askAgain, found, type Asker, type Lookup } from './lookup';

export const SPOTIFY = 'spotify';
export const PHOTOS_AT_ONCE = 50;
export type AskArtists = (ids: string[]) => Promise<Lookup<Map<string, string>>>;
/** What is asked for the users comes with the same key. Besides this there is a quota: docs/SPOTIFY.md. */
const APART_MS = 500;
const TIMEOUT_S = 15;

/** An artist without a photo, or one Spotify doesn't have any more, isn't in the answer. */
export const spotifyPhotos = (app: SpotifyApp, who: Asker): AskArtists => aboutArtists(app, who, ({ images }) => {
  const widest = images[0];
  if (!widest) return null;
  if (!widest.url.startsWith('https://')) throw new Error('an image without an address');
  return widest.url;
});

/** What Spotify calls them. Asked once: somebody may wait for it, and the next round of the job asks again. */
export const spotifyNames = (app: SpotifyApp, who: Asker): AskArtists => aboutArtists(app, who, ({ name }) => {
  if (typeof name !== 'string' || !name.trim()) throw new Error('an artist without a name');
  return name.trim().slice(0, 255);
}, 1);

/** For one run: it keeps the access token, which lasts an hour. `read` throws when it can't read an artist; null: there is nothing. */
function aboutArtists(app: SpotifyApp, who: Asker, read: (artist: any) => string | null, attempts?: number): AskArtists {
  const { signal } = who;
  let token = { value: '', until: 0 };

  async function access(): Promise<Lookup<string>> {
    if (clock.now() < token.until) return found(token.value);
    await takeTurn(SPOTIFY, APART_MS, signal);
    return ask(new URL('/api/token', accountsUrl()), TIMEOUT_S, (body) => {
      const { access_token: value, expires_in: lasts } = body;
      if (typeof value !== 'string' || !value || !(Number(lasts) > 0)) throw new Error('no token');
      token = { value, until: clock.now() + (Number(lasts) - 60) * 1000 };
      return found(value);
    }, {
      signal,
      init: { method: 'POST', headers: basicAuth(app), body: new URLSearchParams({ grant_type: 'client_credentials' }) },
      // How it says that it doesn't know the ID or the secret
      explain: (status) => (status === 400 ? { kind: 'config_error', detail: 'client ID or secret refused', status: 401 } : null),
    });
  }

  return async (ids) => {
    if (ids.length > PHOTOS_AT_ONCE) throw new Error(`${ids.length} artists in one request`);
    const url = new URL(`/v1/artists?${new URLSearchParams({ ids: ids.join(',') })}`, apiUrl());
    return askAgain(async () => {
      const key = await access();
      if (key.kind !== 'found') return key;
      await takeTurn(SPOTIFY, APART_MS, signal);
      return ask(url, TIMEOUT_S, ({ artists }) => {
        if (artists.length !== ids.length) throw new Error(`${artists.length} artists for ${ids.length} IDs`);
        const said = new Map<string, string>();
        ids.forEach((id, i) => { // in the order asked: one that was merged comes back with another ID
          const value = artists[i] && read(artists[i]);
          if (value) said.set(id, value);
        });
        return found(said);
      }, {
        signal,
        init: { headers: { Authorization: `Bearer ${key.value}` } },
        explain: (_, body, plain) => (body?.error?.reason === 'QUOTA_EXCEEDED' ? { ...plain, detail: 'its quota is used up' } : null),
      });
    }, 'Spotify', who, { attempts });
  };
}
