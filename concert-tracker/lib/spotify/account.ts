/**
 * A user's connection to Spotify (#165), docs/SPOTIFY.md: made, shown in the settings, and
 * forgotten with or without what came from there. Server only.
 */
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { open, seal } from '@/lib/secretBox';
import { exchangeCode, profileName, type SpotifyAnswer, type SpotifyApp } from './api';

/** What the user is asked to allow. A step that needs more asks again. */
export const SCOPES = 'user-read-recently-played';
/** From the user's yes; a new access token doesn't make it longer. */
export const LASTS = 180 * 86_400;
export const APP_KEYS = ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'];
export const CALLBACK = '/api/spotify/callback';

const PURPOSE = 'spotify-refresh-token';
export const sealToken = (token: string) => seal(token, PURPOSE);
export const openToken = (sealed: string) => open(sealed, PURPOSE);

const nowSec = () => Math.floor(Date.now() / 1000);

/** This server's app at Spotify, from the global settings. Null: nobody has made one. */
export async function spotifyApp(): Promise<SpotifyApp | null> {
  const rows = await prisma.setting.findMany({ where: { key: { in: APP_KEYS } } });
  const [clientId, clientSecret] = APP_KEYS.map((key) => rows.find((r) => r.key === key)?.value.trim());
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export type Trouble = 'retry' | 'refused' | 'ended';

export interface SpotifyState {
  /** This server has an app at Spotify. */
  available: boolean;
  account: {
    name: string;
    /** Unix seconds: until when the user's yes is good. */
    until: number;
    collectPlays: boolean;
    /** The last answer with plays. */
    checkedAt: number | null;
    trouble: Trouble | null;
    problem: string | null;
    /** Plays in between may be missing. */
    gap: { from: number; to: number } | null;
  } | null;
  /** What is stored, also after the connection is gone. */
  plays: { count: number; from: number } | null;
}

export async function getSpotifyState(userId: number): Promise<SpotifyState> {
  const [app, row, plays] = await Promise.all([
    spotifyApp(),
    prisma.spotifyAccount.findUnique({ where: { userId } }),
    prisma.spotifyPlay.aggregate({ where: { userId }, _count: true, _min: { playedAt: true } }),
  ]);
  return {
    available: app !== null,
    account: row && {
      name: row.name,
      until: row.connectedAt + LASTS,
      collectPlays: row.collectPlays,
      checkedAt: row.checkedAt,
      trouble: row.state === 'ok' ? null : (row.state as Trouble),
      problem: row.problem,
      gap: row.gapFrom !== null && row.gapTo !== null ? { from: row.gapFrom, to: row.gapTo } : null,
    },
    plays: plays._min.playedAt === null ? null : { count: plays._count, from: plays._min.playedAt },
  };
}

/** The user said yes: `code` is what Spotify sent them back with. Connecting again keeps their choices. */
export async function connect(userId: number, app: SpotifyApp, code: string, redirectUri: string, now: number = nowSec()): Promise<SpotifyAnswer<null>> {
  const tokens = await exchangeCode(app, code, redirectUri);
  if (tokens.kind !== 'ok') return tokens;
  const { access, refresh, scopes } = tokens.value;
  if (!refresh) return { kind: 'retry', detail: 'no refresh token' };
  // Also the first request with the new token: an account that isn't on the app's list is refused here.
  // No answer is no reason to stop: the code works once, and the name is only for show.
  const name = await profileName(access);
  if (name.kind === 'refused') return name;
  const data = {
    name: name.kind === 'ok' ? name.value.slice(0, 255) : 'Spotify', refreshToken: sealToken(refresh), scopes: scopes.slice(0, 500),
    connectedAt: now, nextAt: now, state: 'ok', problem: null, troubleSince: null, told: null, remindedAt: null, updatedAt: now,
  };
  await retryWrite(() => prisma.spotifyAccount.upsert({ where: { userId }, update: data, create: { userId, createdAt: now, ...data } }));
  console.log(`[job=spotify] user ${userId}: connected`);
  return { kind: 'ok', value: null };
}

/** Forget the login. `plays`: and all that came from Spotify, so that the numbers are Last.fm's again. */
export async function disconnect(userId: number, { plays }: { plays: boolean }): Promise<void> {
  await retryWrite(() => prisma.$transaction(async (tx) => {
    // First: a collection under way stores its plays together with this row, or not at all.
    await tx.spotifyAccount.deleteMany({ where: { userId } });
    if (!plays) return;
    await tx.spotifyPlay.deleteMany({ where: { userId } });
    await tx.userArtist.updateMany({ where: { userId }, data: { extraPlays: 0, extraPlays12: 0 } });
  }));
  console.log(`[job=spotify] user ${userId}: disconnected${plays ? ', plays deleted' : ''}`);
}

/** Switch collecting on or off. On: asked at once. What was collected stays either way. */
export async function setCollecting(userId: number, on: boolean, now: number = nowSec()): Promise<void> {
  await prisma.spotifyAccount.updateMany({ where: { userId }, data: { collectPlays: on, ...(on && { nextAt: now, troubleSince: null }), updatedAt: now } });
}
