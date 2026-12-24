/**
 * The songs of a concert as a private playlist in the user's Spotify (#182), docs/SPOTIFY.md: what the
 * performers will probably play (lib/setlists/), else their best-known songs. Looked at once a day until
 * the concert is over, and filled anew when what it was made from has changed. Server only.
 */
import { createHash } from 'node:crypto';
import { format } from 'date-fns';
import { concertDay, lastDay, serverToday } from '@/lib/concertDates';
import { normalizeText } from '@/lib/concertList';
import { artistsLabel } from '@/lib/concertRow';
import { cut } from '@/lib/cut';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { likely } from '@/lib/setlists/expected';
import { setlists } from '@/lib/setlists/store';
import { SCOPES } from './account';
import { createPlaylist, fillPlaylist, hasPlaylist, searchTracks, type SpotifyAnswer, type Track } from './api';
import { change, EVERY } from './collect';
import { asUser } from './token';

const DAY = 86_400;
/** What one request can put in. */
const MOST = 100;
/** Of one artist: a whole show. At a festival with many of them, fewer. */
const MOST_EACH = 25;
const LEAST_EACH = 4;
/** Which track a song is changes seldom; that there is none, with a new record. */
const KEEP_FOUND = 180 * DAY;
const KEEP_NONE = 30 * DAY;

const nowSec = () => Math.floor(Date.now() / 1000);

export interface PlaylistState {
  url: string;
  songs: number;
  everybody: boolean;
  gone: boolean;
  problem: string | null;
  updatedAt: number;
}

export async function getPlaylist(userId: number, concertId: number): Promise<PlaylistState | null> {
  const row = await prisma.concertPlaylist.findUnique({ where: { userId_concertId: { userId, concertId } } });
  return row && { url: `https://open.spotify.com/playlist/${row.spotifyId}`, songs: row.songs, everybody: row.everybody, gone: row.gone, problem: row.problem, updatedAt: row.updatedAt };
}

// -- who, and which songs -----------------------------------------------------------

interface Performer {
  id: number;
  name: string;
  spotifyId: string | null;
  followed: boolean;
}

/** In the order of the bill, the headliner first. */
export async function performers(userId: number, concertId: number): Promise<Performer[]> {
  const concert = await prisma.concert.findUnique({
    where: { id: concertId },
    select: { performers: true, artists: { select: { isPrimary: true, artist: { select: { id: true, name: true, spotifyId: true, userStats: { where: { userId }, select: { id: true } } } } } } },
  });
  if (!concert) return [];
  const bill = new Map((JSON.parse(concert.performers) as string[]).map((name, i) => [normalizeText(name), i]));
  const place = (a: { isPrimary: boolean; artist: { name: string } }) => (a.isPrimary ? -1 : bill.get(normalizeText(a.artist.name)) ?? bill.size);
  return [...concert.artists].sort((a, b) => place(a) - place(b)).map(({ artist: { userStats, ...artist } }) => ({ ...artist, followed: userStats.length > 0 }));
}

/** One performer's songs: names to look for, or null for the best-known ones. */
interface Wish {
  artist: { spotifyId: string; name: string };
  names: string[] | null;
  most: number;
}

async function wishes(all: Performer[], everybody: boolean, now: number): Promise<Wish[]> {
  const who = everybody ? all : all.filter((p) => p.followed);
  const most = Math.max(LEAST_EACH, Math.min(MOST_EACH, Math.floor(MOST / Math.max(1, who.length))));
  // Too many for one playlist: the user's own come first, but the order stays the bill's
  const first = new Set([...who.filter((p) => p.followed), ...who.filter((p) => !p.followed)].slice(0, Math.floor(MOST / most)));
  const them = who.filter((p) => first.has(p));
  const lately = await setlists(them.map((p) => p.id), now);
  return them.map(({ id, name, spotifyId }) => {
    const known = lately.get(id);
    return { artist: { spotifyId: spotifyId!, name }, names: known ? likely(known, most) : null, most };
  });
}

/** Two spellings of one name: "Don't" and "Don’t". One of signs only stays as it is. */
const plain = (name: string) => normalizeText(name).replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || normalizeText(name);
/** What comes after a dash or in brackets says which recording it is. */
const VERSION = /\s+[-–—(\[].*$/;
const base = (name: string) => plain(name.replace(VERSION, ''));
/** "Song - Live at Wacken", but not "Live Wire". */
const notTheRecord = (name: string) => /\b(live|demo|instrumental|karaoke|commentary)\b/i.test(VERSION.exec(name)?.[0] ?? '');

/** The recording of a song among the found ones: by this very artist, the one that was on the record first. */
export function pickTrack(found: Track[], artistId: string, song: string): string | null {
  const theirs = found.filter((track) => track.artists.includes(artistId) && (plain(track.name) === plain(song) || base(track.name) === base(song)));
  const exact = (track: Track) => (plain(track.name) === plain(song) ? 0 : notTheRecord(track.name) ? 2 : 1);
  return theirs.sort((a, b) => exact(a) - exact(b))[0]?.id ?? null;
}

const quoted = (name: string) => `"${name.replace(/["\\]/g, ' ').trim()}"`;
type Asking = <T>(ask: (access: string) => Promise<SpotifyAnswer<T>>) => Promise<SpotifyAnswer<T>>;

async function tracksOf(wish: Wish, asking: Asking, now: number): Promise<SpotifyAnswer<string[]>> {
  const { artist, most } = wish;
  if (wish.names === null) {
    const best = new Map<string, string>();
    for (let offset = 0; offset < 30 && best.size < most; offset += 10) {
      const found = await asking((access) => searchTracks(access, `artist:${quoted(artist.name)}`, offset));
      if (found.kind !== 'ok') return found;
      for (const track of found.value) {
        const name = base(track.name);
        if (track.artists[0] === artist.spotifyId && !notTheRecord(track.name) && !best.has(name) && best.size < Math.min(most, 10)) best.set(name, track.id);
      }
      if (found.value.length === 0 || best.size >= 10) break;
    }
    return { kind: 'ok', value: [...best.values()] };
  }
  const names = wish.names.flatMap((name) => name.split(' / ')); // two played as one
  const key = (name: string) => normalizeText(name).slice(0, 191);
  const rows = await prisma.spotifySong.findMany({ where: { artistId: artist.spotifyId, name: { in: names.map(key) } } });
  const known = new Map(rows.filter((r) => r.askedAt > now - (r.trackId ? KEEP_FOUND : KEEP_NONE)).map((r) => [r.name, r.trackId]));
  for (const name of names) {
    if (known.has(key(name))) continue;
    const found = await asking((access) => searchTracks(access, `track:${quoted(name)} artist:${quoted(artist.name)}`));
    if (found.kind !== 'ok') return found; // what was found so far is kept: the next try goes on from there
    const trackId = pickTrack(found.value, artist.spotifyId, name);
    known.set(key(name), trackId);
    const at = { artistId: artist.spotifyId, name: key(name) };
    await retryWrite(() => prisma.spotifySong.upsert({ where: { artistId_name: at }, update: { trackId, askedAt: now }, create: { ...at, trackId, askedAt: now } }));
  }
  return { kind: 'ok', value: names.map((name) => known.get(key(name)) ?? null).filter((id): id is string => id !== null) };
}

// -- the playlist ---------------------------------------------------------------------

/** What it is made from. The same again needs no other songs. */
const basisOf = (all: Wish[]) => createHash('sha1').update(JSON.stringify(all.map((w) => [w.artist.spotifyId, w.names, w.most]))).digest('hex');

export type Made = SpotifyAnswer<null> | { kind: 'nobody' | 'nothing' | 'past' | 'reconnect' };

/** What is being done to a playlist, one after the other. On globalThis: see lib/spotify/token.ts. */
const running = ((globalThis as { __playlists?: Map<string, { wanted: boolean | null; made: Promise<Made> }> }).__playlists ??= new Map());

/** Make it, or bring it up to date. `everybody`: also of performers the user doesn't follow. Null: as it was, for the daily look. */
function inTurn(userId: number, concertId: number, everybody: boolean | null, now: number): Promise<Made> {
  const key = `${userId}-${concertId}`;
  const before = running.get(key);
  if (before && everybody !== null && before.wanted === everybody) return before.made; // pressed twice
  const made: Promise<Made> = (before?.made ?? Promise.resolve()).catch(() => {}).then(() => make(userId, concertId, everybody, now))
    .finally(() => { if (running.get(key)?.made === made) running.delete(key); });
  running.set(key, { wanted: everybody, made });
  return made;
}
export const makePlaylist = (userId: number, concertId: number, everybody: boolean, now: number = nowSec()) => inTurn(userId, concertId, everybody, now);

async function make(userId: number, concertId: number, wanted: boolean | null, now: number): Promise<Made> {
  const asked = wanted !== null;
  const where = { userId_concertId: { userId, concertId } };
  const [concert, account, before] = await Promise.all([
    prisma.concert.findUnique({ where: { id: concertId }, select: { eventName: true, performers: true, dateStart: true, dateEnd: true, cityMapping: { select: { originalCity: true } } } }),
    prisma.spotifyAccount.findUnique({ where: { userId } }),
    prisma.concertPlaylist.findUnique({ where }),
  ]);
  if (!concert || lastDay(concert) < serverToday(now)) return { kind: 'past' };
  if (!account || account.state === 'ended') return { kind: 'ended', detail: 'not connected' };
  if (!SCOPES.split(' ').every((scope) => account.scopes.split(' ').includes(scope))) return { kind: 'reconnect' };
  const asking: Asking = (ask) => asUser(userId, ask, now);

  const there = (await performers(userId, concertId)).filter((p) => p.spotifyId !== null);
  // Following none of them, the user means all; remembered, so that following one later takes nobody out
  const everybody = asked ? wanted || !there.some((p) => p.followed) : before?.everybody ?? false;
  const all = await wishes(there, everybody, now);
  if (all.length === 0) return { kind: 'nobody' };
  const basis = basisOf(all);
  if (before && !before.gone) {
    const kept = await asking((access) => hasPlaylist(access, before.spotifyId));
    if (kept.kind !== 'ok') return kept;
    if (!kept.value.there) {
      // Not made again by itself; the user just pressed the button: then it is what they want.
      if (!asked) {
        await prisma.concertPlaylist.updateMany({ where: { userId, concertId, spotifyId: before.spotifyId }, data: { gone: true, nextAt: null, problem: null, updatedAt: now } });
        return { kind: 'ok', value: null };
      }
    } else if (before.basis === basis) {
      // Looked at again from now on, also when the concert was over and has got a new date
      await prisma.concertPlaylist.updateMany({ where: { userId, concertId }, data: { everybody, problem: null, nextAt: now + DAY } });
      return { kind: 'ok', value: null };
    } else return fill(before.spotifyId);
  }

  // First the songs: an empty playlist is no use to anybody
  const tracks = await songs();
  if (tracks.kind !== 'ok') return tracks;
  if (tracks.value.length === 0) return { kind: 'nothing' };
  const name = cut(`${concert.eventName || artistsLabel(JSON.parse(concert.performers))}, ${concert.cityMapping.originalCity} · ${format(concertDay(concert.dateStart), 'd MMMM yyyy')}`, 100);
  const made = await asking((access) => createPlaylist(access, name, 'To listen to before the concert. Made by Concert Tracker, which keeps it up to date.'));
  if (made.kind !== 'ok') return made;
  // Known before it is filled: the next try fills this one instead of making another
  const row = { spotifyId: made.value, everybody, songs: 0, basis: null, gone: false, problem: null, nextAt: now, updatedAt: now };
  await retryWrite(() => prisma.concertPlaylist.upsert({ where, update: row, create: { userId, concertId, createdAt: now, ...row } }));
  return fill(made.value, tracks.value);

  async function songs(): Promise<SpotifyAnswer<string[]>> {
    const ids = new Set<string>();
    for (const wish of all) {
      const theirs = await tracksOf(wish, asking, now);
      if (theirs.kind !== 'ok') return theirs;
      theirs.value.forEach((id) => ids.add(id));
    }
    return { kind: 'ok', value: [...ids].slice(0, MOST) };
  }
  async function fill(playlist: string, known?: string[]): Promise<Made> {
    const ids = known ? { kind: 'ok' as const, value: known } : await songs();
    if (ids.kind !== 'ok') return ids;
    if (ids.value.length === 0) return { kind: 'nothing' }; // what is in it stays
    const filled = await asking((access) => fillPlaylist(access, playlist, ids.value));
    if (filled.kind !== 'ok') return filled;
    await prisma.concertPlaylist.updateMany({ where: { userId, concertId, spotifyId: playlist }, data: { songs: ids.value.length, basis, everybody, problem: null, nextAt: now + DAY, updatedAt: now } });
    return { kind: 'ok', value: null };
  }
}

/** The connection is over. Who has their plays counted hears it from the collector. */
async function sayEnded(userId: number, detail: string, now: number): Promise<void> {
  const account = await prisma.spotifyAccount.findUnique({ where: { userId } });
  if (!account || account.collectPlays || account.state === 'ended') return;
  const message = account.told === 'ended' ? null : "Spotify is no longer connected, so the playlists of your concerts don't change any more. Connect it again in the settings.";
  await change(account, { state: 'ended', problem: detail.slice(0, 255), troubleSince: now, told: 'ended' }, message, now);
}

/** The daily look at a user's playlists that are due. How many changed, and what went wrong. */
export async function refreshPlaylists(userId: number, now: number = nowSec()): Promise<{ changed: number; troubles: string[] }> {
  const due = await prisma.concertPlaylist.findMany({ where: { userId, nextAt: { lte: now } }, orderBy: { nextAt: 'asc' }, include: { concert: { select: { dateStart: true, dateEnd: true } } } });
  const done = { changed: 0, troubles: [] as string[] };
  for (const { concertId, concert, basis, problem: before } of due) {
    const mine = { userId, concertId };
    if (lastDay(concert) < serverToday(now)) {
      await prisma.concertPlaylist.updateMany({ where: mine, data: { nextAt: null } });
      continue;
    }
    // Before asking: whatever happens, it is tried once a day
    const { count } = await prisma.concertPlaylist.updateMany({ where: { ...mine, nextAt: { lte: now } }, data: { nextAt: now + DAY } });
    if (count === 0) continue;
    const made = await inTurn(userId, concertId, null, now);
    const problem = 'detail' in made ? made.detail : null; // the rest is no failure: nothing to change
    await prisma.concertPlaylist.updateMany({ where: mine, data: { problem: problem?.slice(0, 255) ?? null } });
    if ('detail' in made) {
      done.troubles.push(`playlist: ${made.detail}`);
      if (made.kind === 'refused') continue; // it may be this one only
      // The others would get the same answer. All of them together, once Spotify is there again
      const wait = Math.max(EVERY, (made.kind === 'retry' && made.afterSeconds) || 0);
      await prisma.concertPlaylist.updateMany({ where: { userId, nextAt: { lte: now } }, data: { nextAt: now + wait } });
      // This one after them, and for the second time tomorrow: it may be the only one that fails
      await prisma.concertPlaylist.updateMany({ where: mine, data: { nextAt: now + (before ? DAY : wait + 1) } });
      if (made.kind === 'ended') await sayEnded(userId, made.detail, now);
      break;
    }
    // It works again, as after a wrong key of the app: the next end is news
    if (made.kind === 'ok') await prisma.spotifyAccount.updateMany({ where: { userId, told: 'ended', collectPlays: false }, data: { told: null } });
    if ((await prisma.concertPlaylist.findUnique({ where: { userId_concertId: mine }, select: { basis: true } }))?.basis !== basis) done.changed++;
  }
  return done;
}
