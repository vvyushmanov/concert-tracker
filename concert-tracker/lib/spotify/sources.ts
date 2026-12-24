/**
 * Where a user's artists can come from (#179), docs/SPOTIFY.md: page by page, so that thousands of
 * liked songs are many short requests, and what one source has said stays when another fails.
 * Server only.
 */
import { prisma } from '@/lib/prisma';
import { followedArtists, likedSongs, myPlaylists, playlistSongs, savedAlbums, topArtists, type Page, type Playlist, type SpotifyAnswer, type SpotifyArtist } from './api';
import { asUser } from './token';

/** An artist from a source, and how many of their songs, albums or plays are in it. */
export interface Found extends SpotifyArtist {
  count: number;
}

const RANGES = { month: 'short_term', half: 'medium_term', year: 'long_term' } as const;
/** Not an artist, though Spotify's albums say so. */
export const VARIOUS = /^various artists$/i;

/** One row per artist, the most first. */
function counted(artists: SpotifyArtist[]): Found[] {
  const found = new Map<string, Found>();
  for (const artist of artists) {
    const known = found.get(artist.id);
    if (known) known.count++;
    else if (!VARIOUS.test(artist.name)) found.set(artist.id, { ...artist, count: 1 });
  }
  return [...found.values()];
}

/** `source`: followed | top-month | top-half | top-year | liked | albums | plays | playlist-<id>. `cursor`: `next` of the page before. Null: no such source. */
export async function readSource(userId: number, source: string, cursor: string | null): Promise<SpotifyAnswer<Page<Found>> | null> {
  const page = async (ask: (access: string) => Promise<SpotifyAnswer<Page<SpotifyArtist>>>): Promise<SpotifyAnswer<Page<Found>>> => {
    const answer = await asUser(userId, ask);
    return answer.kind === 'ok' ? { kind: 'ok', value: { ...answer.value, items: counted(answer.value.items) } } : answer;
  };
  const offset = cursor === null ? 0 : Number(cursor);
  if (source === 'followed') return page((access) => followedArtists(access, cursor));
  if (!Number.isInteger(offset) || offset < 0) return null;
  const range = source.startsWith('top-') && Object.hasOwn(RANGES, source.slice(4)) ? RANGES[source.slice(4) as keyof typeof RANGES] : null;
  if (range) return page((access) => topArtists(access, range, offset));
  if (source === 'liked') return page((access) => likedSongs(access, offset));
  if (source === 'albums') return page((access) => savedAlbums(access, offset));
  if (source === 'plays') return { kind: 'ok', value: { items: await playedArtists(userId), next: null, total: null } };
  const playlist = /^playlist-([0-9A-Za-z]{10,40})$/.exec(source)?.[1];
  return playlist ? page((access) => playlistSongs(access, playlist, offset)) : null;
}

/** Whom the user has listened to, as far as their plays are stored. Without an ID: only the history file knows them. */
async function playedArtists(userId: number): Promise<Found[]> {
  const rows = await prisma.spotifyPlay.groupBy({ by: ['artistName'], where: { userId }, _count: true, _max: { artistId: true } });
  return rows
    .map((r) => ({ id: r._max.artistId ?? '', name: r.artistName, image: null, count: r._count }))
    .filter((r) => !VARIOUS.test(r.name))
    .sort((a, b) => b.count - a.count);
}

export const readPlaylists = (userId: number, offset: number): Promise<SpotifyAnswer<Page<Playlist>>> => asUser(userId, (access) => myPlaylists(access, offset));
