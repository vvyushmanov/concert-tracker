/**
 * Access to a user's Spotify (#179). Every request for a user takes its token here: with a new
 * access token Spotify may give a new refresh token, and the old one stops working. Two that
 * refresh at the same moment would look like the end of the connection to one of them.
 * Server only.
 */
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { openToken, sealToken, spotifyApp } from './account';
import { refreshTokens, type SpotifyAnswer } from './api';

/** Shorter than the hour it lasts, and than the time between two collections. */
const KEEP = 20 * 60;

interface Kept {
  key: string;
  at: number;
  answer: Promise<SpotifyAnswer<string>>;
}
/** On globalThis: the start-up hook and the routes are separate bundles, each with its own copy of this module. */
const kept = ((globalThis as { __spotifyTokens?: Map<number, Kept> }).__spotifyTokens ??= new Map());

const nowSec = () => Math.floor(Date.now() / 1000);

export async function accessToken(userId: number, now: number = nowSec()): Promise<SpotifyAnswer<string>> {
  const [app, account] = await Promise.all([spotifyApp(), prisma.spotifyAccount.findUnique({ where: { userId } })]);
  if (!app) return { kind: 'refused', detail: 'this server has no Spotify app' };
  if (!account) return { kind: 'ended', detail: 'not connected' };
  const key = [account.connectedAt, app.clientId, app.clientSecret].join(' ');
  const known = kept.get(userId);
  // Whoever asks may have read the clock before the other did: a round passes the time it began.
  if (known?.key === key && Math.abs(now - known.at) < KEEP) return known.answer;

  const refresh = async (): Promise<SpotifyAnswer<string>> => {
    let sealed = account.refreshToken;
    for (;;) {
      const token = openToken(sealed);
      if (token === null) return { kind: 'ended', detail: "this server can't read the stored login" };
      const tokens = await refreshTokens(app, token);
      if (tokens.kind === 'ended') {
        // The other pod of a rollout may have been faster: then the row has a newer one.
        const row = await prisma.spotifyAccount.findUnique({ where: { userId }, select: { refreshToken: true } });
        if (!row || row.refreshToken === sealed) return tokens;
        sealed = row.refreshToken;
        continue;
      }
      if (tokens.kind !== 'ok') return tokens;
      if (tokens.value.refresh) {
        // Before anything else can fail: the old one has just stopped working.
        // Not over a newer one: they may have just signed in with Spotify (#196).
        const [old, refreshToken] = [sealed, sealToken(tokens.value.refresh)];
        await retryWrite(() => prisma.spotifyAccount.updateMany({ where: { userId, connectedAt: account.connectedAt, refreshToken: old }, data: { refreshToken } }));
      }
      return { kind: 'ok', value: tokens.value.access };
    }
  };
  const mine: Kept = { key, at: now, answer: refresh() };
  kept.set(userId, mine);
  const forget = () => { if (kept.get(userId) === mine) kept.delete(userId); };
  const answer = await mine.answer.catch((e) => { forget(); throw e; });
  if (answer.kind !== 'ok') forget();
  return answer;
}

/** One request for a user: `ask` gets their access token. */
export async function asUser<T>(userId: number, ask: (access: string) => Promise<SpotifyAnswer<T>>, now?: number): Promise<SpotifyAnswer<T>> {
  const token = await accessToken(userId, now);
  return token.kind === 'ok' ? ask(token.value) : token;
}
