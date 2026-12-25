/**
 * A user's connection to Spotify (#165), docs/SPOTIFY.md: made, shown in the settings, and
 * forgotten with or without what came from there. Server only.
 */
import { link, unlink } from '@/lib/identities';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { open, seal } from '@/lib/secretBox';
import { exchangeCode, profile, type SpotifyAnswer, type SpotifyApp } from './api';
import { recountPlays } from './count';

/** What the user is asked to allow: all of it at once, so that they are asked once (#179). */
const PLAYS = 'user-read-recently-played';
/** To read whom they follow, like and listen to. */
const ARTISTS = ['user-follow-read', 'user-top-read', 'user-library-read', 'playlist-read-private', 'playlist-read-collaborative'];
const FOLLOW = 'user-follow-modify';
const PLAYLISTS = 'playlist-modify-private';
export const SCOPES = [PLAYS, ...ARTISTS, FOLLOW, PLAYLISTS].join(' ');
/** From the user's yes; a new access token doesn't make it longer. */
export const LASTS = 180 * 86_400;
export const APP_KEYS = ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'];
export const CALLBACK = '/api/spotify/callback';

const PURPOSE = 'spotify-refresh-token';
export const sealToken = (token: string) => seal(token, PURPOSE);
export const openToken = (sealed: string) => open(sealed, PURPOSE);

/** The app asks for more today than these. */
const lacks = (scopes: string) => !SCOPES.split(' ').every((scope) => scopes.split(' ').includes(scope));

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
    /** They can sign in with it. Not if they connected it before that was possible: nobody knows whose account it is (#196). */
    signsIn: boolean;
    /** Unix seconds: until when the user's yes is good. */
    until: number;
    collectPlays: boolean;
    /** The last answer with plays. */
    checkedAt: number | null;
    trouble: Trouble | null;
    problem: string | null;
    /** Plays in between may be missing. */
    gap: { from: number; to: number } | null;
    /** The user has allowed less than the app asks for today: they connected before it asked for more. */
    lacks: boolean;
    /** `toPush`: so many would be followed there if `push` were switched on, as far as is known. */
    follows: { pull: boolean; push: boolean; checkedAt: number | null; problem: string | null; toPush: number };
  } | null;
  /** What is stored, also after the connection is gone. */
  plays: { count: number; from: number } | null;
  /** What the user's history file covers, in order of time. */
  file: { from: number; to: number }[];
  /** Follows that came from Spotify, and only from there. */
  onlyFromSpotify: number;
}

const LISTED = 'SPOTIFY_LISTED';
/**
 * Spotify lets in only its app's owner and the few people put on a list there by hand, and tells nobody
 * who they are. So an admin says it here, on the Users page (#359): the setup offers Spotify to them only.
 */
export async function setListed(userId: number, listed: boolean, now: number = nowSec()): Promise<void> {
  const where = { userId, key: LISTED };
  await retryWrite(async () => {
    if (!listed) await prisma.userSetting.deleteMany({ where });
    else await prisma.userSetting.upsert({ where: { userId_key: where }, update: {}, create: { ...where, value: 'true', valueType: 'bool', createdAt: now, updatedAt: now } });
  });
}
/** Those who are on it, as far as an admin said so. */
export const listedUsers = async (userId?: number): Promise<Set<number>> =>
  new Set((await prisma.userSetting.findMany({ where: { key: LISTED, userId }, select: { userId: true } })).map((row) => row.userId));

/** Whom they follow here and never had among their follows there, by Spotify's ID. */
export async function notThere(userId: number): Promise<string[]> {
  const [here, seen] = await Promise.all([
    prisma.userArtist.findMany({ where: { userId, artist: { spotifyId: { not: null } } }, select: { artist: { select: { spotifyId: true } } } }),
    prisma.spotifyFollow.findMany({ where: { userId }, select: { spotifyId: true } }),
  ]);
  const known = new Set(seen.map((f) => f.spotifyId));
  return [...new Set(here.map((f) => f.artist.spotifyId!))].filter((id) => !known.has(id));
}

/** They may go with "Delete everything": nobody touched them since, and no other source has numbers for them. */
const onlyFromSpotify = (userId: number) => ({ userId, viaSpotify: true, favorite: false, playcount: 0 });

export async function getSpotifyState(userId: number): Promise<SpotifyState> {
  const [app, row, plays, ranges, follows, toPush, identity] = await Promise.all([
    spotifyApp(),
    prisma.spotifyAccount.findUnique({ where: { userId } }),
    prisma.spotifyPlay.aggregate({ where: { userId }, _count: true, _min: { playedAt: true } }),
    prisma.spotifyFileRange.findMany({ where: { userId }, orderBy: { fromAt: 'asc' } }),
    prisma.userArtist.count({ where: onlyFromSpotify(userId) }),
    notThere(userId),
    prisma.identity.findUnique({ where: { userId_provider: { userId, provider: 'spotify' } }, select: { id: true } }),
  ]);
  return {
    available: app !== null,
    account: row && {
      name: row.name,
      signsIn: identity !== null,
      until: row.connectedAt + LASTS,
      collectPlays: row.collectPlays,
      checkedAt: row.checkedAt,
      trouble: row.state === 'ok' ? null : (row.state as Trouble),
      problem: row.problem,
      gap: row.gapFrom !== null && row.gapTo !== null ? { from: row.gapFrom, to: row.gapTo } : null,
      lacks: lacks(row.scopes),
      follows: { pull: row.pullFollows, push: row.pushFollows, checkedAt: row.followsAt, problem: row.followsProblem, toPush: toPush.length },
    },
    plays: plays._min.playedAt === null ? null : { count: plays._count, from: plays._min.playedAt },
    file: ranges.map((r) => ({ from: r.fromAt, to: r.toAt })),
    onlyFromSpotify: follows,
  };
}

/** Somebody who has just come back from Spotify with a yes. */
export interface SpotifyLogin {
  accountId: string;
  name: string;
  refresh: string;
  scopes: string;
}

/** Who said yes: `code` is what Spotify sent them back with. It works once. */
export async function logIn(app: SpotifyApp, code: string, redirectUri: string): Promise<SpotifyAnswer<SpotifyLogin>> {
  const tokens = await exchangeCode(app, code, redirectUri);
  if (tokens.kind !== 'ok') return tokens;
  const { access, refresh, scopes } = tokens.value;
  if (!refresh) return { kind: 'retry', detail: 'no refresh token' };
  // Also the first request with the new token: an account that isn't on the app's list is refused here.
  // Without an answer they have to try again, the code is used up: a connection that nobody knows the
  // account of could be another one than the user signs in with.
  const who = await profile(access);
  return who.kind === 'ok' ? { kind: 'ok', value: { ...who.value, refresh, scopes } } : who;
}

/**
 * Keep the connection, and let the user sign in with it from now on (#196). Connecting again keeps
 * their choices. False, and nothing changes: this Spotify account is another user's here.
 */
export async function connect(userId: number, { accountId, name, refresh, scopes }: SpotifyLogin, now: number = nowSec()): Promise<boolean> {
  const data = {
    name: name.slice(0, 255), refreshToken: sealToken(refresh), scopes: scopes.slice(0, 500),
    connectedAt: now, nextAt: now, state: 'ok', problem: null, troubleSince: null, told: null, remindedAt: null, updatedAt: now,
    followsSeen: false, followsProblem: null, topNextAt: null, // it may be another account of theirs
  };
  const connected = await retryWrite(() => prisma.$transaction(async (tx) => {
    if (!(await link(tx, userId, 'spotify', { subject: accountId, name }, now))) return false;
    await tx.spotifyAccount.upsert({ where: { userId }, update: data, create: { userId, createdAt: now, ...data } });
    await tx.spotifyTop.deleteMany({ where: { userId } });
    return true;
  }));
  if (!connected) return false;
  await prisma.spotifyAccount.updateMany({ where: { userId, OR: [{ pullFollows: true }, { pushFollows: true }] }, data: { followsNextAt: now } });
  console.log(`[job=spotify] user ${userId}: connected`);
  return true;
}

/**
 * They have signed in with it. A connection that isn't over stays: only the login is newer, and Spotify
 * has just answered. The 180 days don't start anew, because Spotify hasn't asked them again.
 * True: it had to be made anew.
 */
export async function renew(userId: number, login: SpotifyLogin, now: number = nowSec()): Promise<boolean> {
  const row = await prisma.spotifyAccount.findUnique({ where: { userId } });
  if (row && row.state !== 'ended' && now < row.connectedAt + LASTS && !lacks(row.scopes)) {
    const data = {
      refreshToken: sealToken(login.refresh), scopes: login.scopes.slice(0, 500), state: 'ok', problem: null, troubleSince: null, told: null, updatedAt: now,
      ...(row.state === 'refused' && { nextAt: now }), // else asked once a day only
    };
    await retryWrite(() => prisma.spotifyAccount.updateMany({ where: { userId, connectedAt: row.connectedAt }, data }));
    return false;
  }
  return connect(userId, login, now);
}

/**
 * Forget the login. `plays`: and what came from Spotify, so that only Last.fm's numbers of old are left (count.ts).
 * `follows`: and the artists that are followed only because of it. False, and nothing changes:
 * they have no other way to sign in (#196).
 */
export async function disconnect(userId: number, { plays, follows = false }: { plays: boolean; follows?: boolean }): Promise<boolean> {
  // First: a collection under way stores its plays together with this row, or not at all.
  const gone = await retryWrite(() => prisma.$transaction(async (tx) => {
    if (!(await unlink(tx, userId, 'spotify'))) return false;
    await tx.spotifyAccount.deleteMany({ where: { userId } });
    return true;
  }));
  if (!gone) return false;
  if (plays) {
    // In parts: years of plays in one transaction would hold the table for long.
    while ((await retryWrite(() => prisma.$executeRaw`DELETE FROM SpotifyPlay WHERE userId = ${userId} LIMIT 10000`)) > 0);
    await retryWrite(() => prisma.$transaction([
      prisma.spotifyFollow.deleteMany({ where: { userId } }),
      prisma.spotifyFileRange.deleteMany({ where: { userId } }),
      prisma.concertPlaylist.deleteMany({ where: { userId } }), // the playlists themselves are the user's
      prisma.artistHint.deleteMany({ where: { userId } }), // they say whom the user has played
    ]));
    await recountPlays(userId);
  }
  if (follows) await retryWrite(() => prisma.userArtist.deleteMany({ where: onlyFromSpotify(userId) }));
  console.log(`[job=spotify] user ${userId}: disconnected${plays ? ', plays deleted' : ''}${follows ? ', their artists unfollowed' : ''}`);
  return true;
}

/** Switch collecting on or off. On: asked at once. What was collected stays either way. */
export async function setCollecting(userId: number, on: boolean, now: number = nowSec()): Promise<void> {
  await prisma.spotifyAccount.updateMany({ where: { userId }, data: { collectPlays: on, ...(on && { nextAt: now, troubleSince: null }), updatedAt: now } });
}
