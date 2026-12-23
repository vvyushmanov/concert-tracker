/** What an artist will probably play (#17): from their latest shows. No database and no network in here. */
import { normalizeText } from '@/lib/concertList';
import type { Show } from './setlistfm';

/** The songs of this many shows are counted. */
const SHOWS = 10;
/** Fewer songs: nobody has written the rest down, or it was a guest appearance. */
const LEAST_SONGS = 4;
/** A show this much older than the newest one was another tour. */
const TOUR = 400 * 86_400;

export interface Expected {
  /** Counted shows. */
  shows: number;
  last: Show;
  /** So many of the songs, the first ones, are the newest show's. */
  lastSongs: number;
  /** [name, in how many of the shows]: in the order of the newest show, then the others, the most played first. */
  songs: [string, number][];
}

export function expected(all: Show[], today: number): Expected | null {
  const known = all.filter((show) => show.songs.length >= LEAST_SONGS && show.at <= today).sort((a, b) => b.at - a.at);
  const last = known[0];
  if (!last) return null;
  const shows = known.filter((show) => show.at > last.at - TOUR).slice(0, SHOWS);
  const times = new Map<string, { name: string; times: number }>();
  for (const show of shows) {
    for (const [key, name] of new Map(show.songs.map((song) => [normalizeText(song), song]))) {
      const song = times.get(key);
      if (song) song.times++;
      else times.set(key, { name, times: 1 });
    }
  }
  const newest = new Set(last.songs.map(normalizeText));
  const others = [...times.keys()].filter((key) => !newest.has(key)).sort((a, b) => times.get(b)!.times - times.get(a)!.times);
  return { shows: shows.length, last, lastSongs: newest.size, songs: [...newest, ...others].map((key) => [times.get(key)!.name, times.get(key)!.times]) };
}

/** Those worth learning: played at the newest show, or at two of five at least. The most likely `most` of them, in order. */
export function likely({ shows, songs, lastSongs }: Pick<Expected, 'shows' | 'songs' | 'lastSongs'>, most: number): string[] {
  const worth = songs.map(([name, times], i) => ({ name, times, i })).filter(({ times, i }) => i < lastSongs || times / shows >= 0.4);
  const kept = [...worth].sort((a, b) => b.times - a.times || a.i - b.i).slice(0, most);
  return kept.sort((a, b) => a.i - b.i).map(({ name }) => name);
}
