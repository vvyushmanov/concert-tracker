/**
 * What is shown where a concert has no poster (#352): the photo of one of its artists, else the first letter of a name.
 * Most of what the search finds comes without one. It is worked out for each user and never stored as the concert's
 * picture, so a poster that comes later takes its place by itself. Pure.
 */
import { primaryArtist, rowArtists, type RowConcert } from './concertRow';
import type { ListArtist } from './concertList';

export interface StandIn {
  photo: string | null;
  /** Whose photo it is, or whose first letter. */
  name: string;
}

type Billed = { isPrimary: boolean; artist: ListArtist & { imageUrl?: string | null } };

/** Null: it has a poster. The order is that of the row's title (rowArtists()), then the headliner. */
export function standIn(c: Omit<RowConcert, 'artists'> & { imageUrl: string | null; artists?: Billed[] }): StandIn | null {
  if (c.imageUrl) return null;
  const all = c.artists ?? [];
  const names = [...rowArtists(c), primaryArtist(c)?.name].filter((name) => name !== undefined);
  for (const name of names) {
    const photo = all.find(({ artist }) => artist.name === name)?.artist.imageUrl;
    if (photo) return { photo, name };
  }
  return { photo: null, name: names[0] ?? c.eventName };
}

/** The first letter or digit of a name, "…And Oceans" → "A"; its first sign if it has none. */
export const initial = (name: string): string => (name.match(/[\p{L}\p{N}]/u)?.[0] ?? Array.from(name.trim())[0] ?? '').toUpperCase();
