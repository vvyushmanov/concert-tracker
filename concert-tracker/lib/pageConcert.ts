import { isFestival, lowestPrice, type Price } from './concertRow';
import type { ConcertStatus } from './concertStatus';
import type { FlightBrief } from './flights/view';
import type { News } from './news';

/**
 * A concert as the concerts page gets it (#12): what its rows, tours, filters and search
 * read. The browser has all of the user's concerts, a festival with 300 artists among them:
 * whole records made that megabytes.
 */
export interface PageConcert {
  id: number;
  eventName: string;
  dateStart: number;
  dateEnd: number;
  createdAt: number;
  venue: string;
  imageUrl: string | null;
  /** Set once the source stopped listing it (lib/delisted.ts). */
  delistedAt: number | null;
  cityMapping: { originalCity: string };
  countryObj: { name: string; code: string } | null;
  /** isFestival(), in place of the performers. */
  festival: boolean;
  /** lowestPrice(), in place of the ticket links. */
  price: Price | null;
  status: ConcertStatus;
  distanceKm: number | null;
  near: boolean;
  /** New since the user's previous visit (#40). */
  news: News | null;
  /** The best flight there (#39); upcoming concerts only. */
  flight: FlightBrief | null;
  /** The headliner first. One the user doesn't follow is only a name. */
  artists: { isPrimary: boolean; artist: { id: number; name: string; followed?: boolean; playcount?: number; favorite?: boolean } }[];
}

/** `c`: from getRelevantConcerts(), untyped as its result is. */
export function toPageConcert(c: any, news: News | null = null, flight: FlightBrief | null = null): PageConcert {
  return {
    id: c.id,
    eventName: c.eventName,
    dateStart: c.dateStart,
    dateEnd: c.dateEnd,
    createdAt: c.createdAt,
    venue: c.venue,
    imageUrl: c.imageUrl,
    delistedAt: c.delistedAt,
    cityMapping: { originalCity: c.cityMapping.originalCity },
    countryObj: c.countryObj && { name: c.countryObj.name, code: c.countryObj.code },
    festival: isFestival(c),
    price: lowestPrice(c.ticketLinks, c.eventUrl),
    status: c.status,
    distanceKm: c.distanceKm,
    near: c.near,
    news,
    flight,
    artists: c.artists.map(({ isPrimary, artist: { id, name, followed, playcount, favorite } }: PageConcert['artists'][number]) => ({
      isPrimary,
      artist: followed ? { id, name, followed, playcount, favorite } : { id, name },
    })),
  };
}
