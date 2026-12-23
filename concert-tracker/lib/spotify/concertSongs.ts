/** What a concert's page shows of its songs (#17, #182). Server only. */
import { lastDay, serverToday } from '@/lib/concertDates';
import { prisma } from '@/lib/prisma';
import { knownSetlists, setlists, type Setlist } from '@/lib/setlists/store';
import { getSpotifyState } from './account';
import { getPlaylist, performers, type PlaylistState } from './playlist';

/** Setlists on one page. At a festival the user follows more than anybody reads. */
const MOST = 8;

export interface ConcertSongs {
  setlists: (Setlist & { name: string })[];
  /** There may be more: setlist.fm is to be asked first. */
  due: boolean;
  playlist: PlaylistState | null;
  /** What the user can do about a playlist. 'no': this server has no app at Spotify, the concert is over, or nobody of the bill is known there. */
  can: 'make' | 'connect' | 'reconnect' | 'no';
  /** Performers with an ID on Spotify: those the user follows, and all. */
  followed: number;
  all: number;
}

/** `ask`: ask setlist.fm for what is due, however long that takes. Otherwise what is known, at once. */
export async function getConcertSongs(userId: number, concertId: number, ask: boolean): Promise<ConcertSongs | null> {
  const concert = await prisma.concert.findUnique({ where: { id: concertId }, select: { dateStart: true, dateEnd: true } });
  if (!concert) return null;
  const [everybody, playlist, { available, account }] = await Promise.all([performers(userId, concertId), getPlaylist(userId, concertId), getSpotifyState(userId)]);
  const past = lastDay(concert) < serverToday();
  // Followed ones, or the headliner. When it is over, nobody needs to know what will be played.
  const shown = past ? [] : (everybody.some((p) => p.followed) ? everybody.filter((p) => p.followed) : everybody.slice(0, 1)).slice(0, MOST);
  const ids = shown.map((p) => p.id);
  const { setlists: known, due } = ask ? { setlists: await setlists(ids), due: false } : await knownSetlists(ids);
  const there = everybody.filter((p) => p.spotifyId !== null);
  return {
    setlists: shown.flatMap((p) => (known.has(p.id) ? [{ ...known.get(p.id)!, name: p.name }] : [])),
    due,
    playlist,
    can: !available || past || there.length === 0 ? 'no' : !account || account.trouble === 'ended' ? 'connect' : account.lacks ? 'reconnect' : 'make',
    followed: there.filter((p) => p.followed).length,
    all: there.length,
  };
}
