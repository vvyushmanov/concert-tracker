/**
 * What artists have played lately, asked for when somebody needs it and kept for a week
 * (#17), docs/SETLISTS.md. setlist.fm allows 1,440 requests a day and two a second. Server only.
 */
import { serverToday } from '@/lib/concertDates';
import { endPause, Guard } from '@/lib/flights/limits';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { expected } from './expected';
import { latestShows } from './setlistfm';

export const SETLIST_KEY = 'SETLISTFM_API_KEY';
const WEEK = 7 * 86_400;
/** After no answer. */
const SOON = 3600;
const APART_MS = 600;

export interface Setlist {
  artistId: number;
  /** How many shows `songs` counts. */
  shows: number;
  lastSongs: number;
  lastAt: number;
  lastPlace: string | null;
  lastUrl: string;
  songs: [string, number][];
}

/** On globalThis: the routes and the start-up hook are separate bundles, and setlist.fm counts them as one. */
const queue = ((globalThis as { __setlists?: { last: Promise<unknown>; failures: number } }).__setlists ??= { last: Promise.resolve(), failures: 0 });

async function apiKey(): Promise<string | null> {
  return (await prisma.setting.findUnique({ where: { key: SETLIST_KEY } }))?.value.trim() || null;
}
export const hasSetlists = async () => (await apiKey()) !== null;

/** What is known of these artists, after asking for those whose week is over. One nothing is known of is not in it. */
export async function setlists(artistIds: number[], now: number = Math.floor(Date.now() / 1000)): Promise<Map<number, Setlist>> {
  const key = await apiKey();
  if (!key) return new Map(); // also what was known: without a key nobody keeps it true
  const artists = await prisma.artist.findMany({ where: { id: { in: artistIds }, mbid: { not: null } }, select: { id: true, mbid: true, setlist: { select: { nextAt: true, mbid: true } } } });
  // One after the other, whoever asks
  const asked = queue.last.then(async () => {
    const guard = await Guard.load('setlistfm');
    guard.failures = queue.failures; // a page asks for one or two: three in a row are of several pages
    for (const { id, mbid, setlist } of artists) {
      if (setlist && setlist.mbid === mbid && setlist.nextAt > now) continue;
      if (guard.paused) break;
      await refresh(key, guard, id, mbid!, now);
      queue.failures = guard.failures;
    }
  });
  queue.last = asked.catch(() => {});
  await asked;
  // Of an MBID they no longer have it would be a stranger's
  const own = new Map(artists.map(({ id, mbid }) => [id, mbid]));
  const rows = (await prisma.artistSetlist.findMany({ where: { artistId: { in: artistIds }, shows: { gt: 0 } } })).filter((row) => own.get(row.artistId) === row.mbid);
  return new Map(rows.map(({ artistId, shows, lastSongs, lastAt, lastPlace, lastUrl, songs }) => [artistId, { artistId, shows, lastSongs, lastAt: lastAt!, lastPlace, lastUrl: lastUrl!, songs: JSON.parse(songs) }]));
}

async function refresh(key: string, guard: Guard, artistId: number, mbid: string, now: number): Promise<void> {
  // Somebody else may have asked while this one waited for its turn
  const known = await prisma.artistSetlist.findUnique({ where: { artistId }, select: { nextAt: true, mbid: true } });
  const same = known?.mbid === mbid;
  if (known && same && known.nextAt > now) return;
  const answer = await latestShows(key, mbid);
  await guard.record(answer);
  await new Promise((resolve) => setTimeout(resolve, APART_MS));
  if (answer.kind !== 'ok') {
    // What was known stays, unless it was somebody else's
    const none = { mbid, nextAt: now + SOON, checkedAt: null, shows: 0, songs: '[]' };
    await retryWrite(() => prisma.artistSetlist.upsert({ where: { artistId }, update: same ? { nextAt: none.nextAt } : none, create: { artistId, ...none } }));
    return;
  }
  const will = expected(answer.value, serverToday(now));
  const data = {
    mbid, nextAt: now + WEEK, checkedAt: now, shows: will?.shows ?? 0, lastSongs: will?.lastSongs ?? 0, songs: JSON.stringify(will?.songs ?? []),
    lastAt: will?.last.at ?? null, lastPlace: will?.last.place ?? null, lastUrl: will?.last.url ?? null,
  };
  await retryWrite(() => prisma.artistSetlist.upsert({ where: { artistId }, update: data, create: { artistId, ...data } }));
}

/** Another key was saved: whoever got no answer with the old one is asked about at once. */
export async function checkSetlistsNow(): Promise<void> {
  await endPause('setlistfm');
  queue.failures = 0;
  await prisma.artistSetlist.updateMany({ where: { checkedAt: null }, data: { nextAt: 0 } });
}
