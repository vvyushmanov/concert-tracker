/**
 * Search, artist options and sorting for concert lists. Pure functions, used by
 * the concerts page (client) and its server component.
 */

export interface ListArtist {
  id: number;
  name: string;
  playcount?: number;
  followed?: boolean;
  /** One of the user's favorites (#15). */
  favorite?: boolean;
}

export interface ListConcert {
  id: number;
  eventName: string;
  venue: string;
  dateStart: number;
  createdAt?: number;
  /** Km from the user's home city, null when unknown. */
  distanceKm?: number | null;
  cityMapping?: { originalCity?: string | null } | null;
  countryObj?: { name?: string | null } | null;
  artist?: ListArtist | null;
  artists?: { isPrimary: boolean; artist: ListArtist }[];
}

export type SortKey = 'date' | 'artist' | 'playcount' | 'recent' | 'distance';

/** Lower case, without diacritics: "Düsseldorf" → "dusseldorf". */
export function normalizeText(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

/** Every performer on the concert, the primary artist included. */
function performers(c: ListConcert): ListArtist[] {
  if (c.artists && c.artists.length > 0) return c.artists.map((ac) => ac.artist);
  return c.artist ? [c.artist] : [];
}

/** Search the event name, the whole lineup, the venue and the city. */
export function matchesSearch(c: ListConcert, query: string): boolean {
  const q = normalizeText(query.trim());
  if (!q) return true;
  const fields = [
    c.eventName,
    c.venue,
    c.cityMapping?.originalCity,
    c.countryObj?.name,
    ...performers(c).map((a) => a.name),
  ];
  return fields.some((f) => normalizeText(f).includes(q));
}

/** Here the part in brackets says which of two cities it is, not which part of one (#273). */
export const OWN_CITY = ['Frankfurt (Oder)'];

/** Is it in this city, whatever the accents? "Lille" has the concerts in "Lille (Wasquehal)" too, a suburb as the source writes it. */
export function inCity(c: Pick<ListConcert, 'cityMapping'>, city: string): boolean {
  const itsCity = normalizeText(c.cityMapping?.originalCity).trim();
  const asked = normalizeText(city).trim();
  return itsCity === asked || (itsCity.startsWith(`${asked} (`) && !OWN_CITY.some((c) => normalizeText(c) === itsCity));
}

/**
 * The artist this concert is on the list for: the followed performer with the
 * highest playcount, or the primary artist when none is followed.
 */
export function userArtistOn(c: ListConcert): ListArtist | null {
  const followed = (c.artists ?? []).map((ac) => ac.artist).filter((a) => a.followed);
  if (followed.length > 0) {
    return followed.reduce((best, a) => ((a.playcount ?? 0) > (best.playcount ?? 0) ? a : best));
  }
  return c.artist ?? c.artists?.[0]?.artist ?? null;
}

/** Followed artists that play at least one of the concerts, by name. */
export function followedArtistOptions(concerts: ListConcert[]): { id: number; name: string }[] {
  const byId = new Map<number, string>();
  for (const c of concerts) {
    for (const ac of c.artists ?? []) {
      if (ac.artist.followed) byId.set(ac.artist.id, ac.artist.name);
    }
  }
  return Array.from(byId, ([id, name]) => ({ id, name })).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  );
}

/** A sorted copy. Ties fall back to the date, then the id, so the order is stable. */
export function sortConcerts<T extends ListConcert>(concerts: T[], sortBy: SortKey): T[] {
  const byDate = (a: T, b: T) => a.dateStart - b.dateStart || a.id - b.id;
  const cmp = (a: T, b: T): number => {
    switch (sortBy) {
      case 'artist': {
        const an = userArtistOn(a)?.name ?? '';
        const bn = userArtistOn(b)?.name ?? '';
        return an.localeCompare(bn, undefined, { sensitivity: 'base' }) || byDate(a, b);
      }
      case 'playcount':
        return (userArtistOn(b)?.playcount ?? 0) - (userArtistOn(a)?.playcount ?? 0) || byDate(a, b);
      case 'recent':
        return (b.createdAt ?? 0) - (a.createdAt ?? 0) || byDate(a, b);
      case 'distance':
        // Unknown distances last.
        return (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || byDate(a, b);
      case 'date':
      default:
        return byDate(a, b);
    }
  };
  return [...concerts].sort(cmp);
}
