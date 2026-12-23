/** What the way back from Spotify does (lib/oauth/flow.ts), without a browser. For the database tests. */
import { connect as keep, logIn } from '@/lib/spotify/account';
import type { SpotifyApp } from '@/lib/spotify/api';

export async function connect(userId: number, app: SpotifyApp, code: string, redirectUri: string, now: number) {
  const login = await logIn(app, code, redirectUri);
  if (login.kind !== 'ok') return login;
  return { kind: (await keep(userId, login.value, now)) ? ('ok' as const) : ('taken' as const), value: null };
}
