import { isCloser } from './closer';
import { isFestival, lowestPrice, type Price } from './concertRow';
import type { ConcertStatus } from './concertStatus';
import type { HomeInfo } from './distance';
import { briefFlight, type Flight, type FlightBrief } from './flights/view';
import type { News } from './news';
import { standIn, type StandIn } from './standIn';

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
  /** The poster. */
  imageUrl: string | null;
  /** Without a poster only. */
  standIn?: StandIn;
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
  /** Within the user's "Closer to home", by isCloser(). */
  near: boolean;
  /** New since the user's previous visit (#40). */
  news: News | null;
  /** The best flight there (#39); upcoming concerts only. */
  flight: FlightBrief | null;
  /** The headliner first. One the user doesn't follow is only a name. */
  artists: { isPrimary: boolean; artist: { id: number; name: string; followed?: boolean; playcount?: number; favorite?: boolean } }[];
}

/** `c` here and below: from getRelevantConcerts(), untyped as its result is. */
const basics = (c: any) => ({
  id: c.id,
  eventName: c.eventName,
  dateStart: c.dateStart,
  dateEnd: c.dateEnd,
  venue: c.venue,
  cityMapping: { originalCity: c.cityMapping.originalCity },
  countryObj: c.countryObj && { name: c.countryObj.name, code: c.countryObj.code },
  status: c.status,
});

const picture = (c: any): Pick<PageConcert, 'imageUrl' | 'standIn'> => {
  const instead = standIn(c);
  return { imageUrl: c.imageUrl, ...(instead && { standIn: instead }) };
};

const lineup = (c: any): PageConcert['artists'] =>
  c.artists.map(({ isPrimary, artist: { id, name, followed, playcount, favorite } }: PageConcert['artists'][number]) => ({
    isPrimary,
    artist: followed ? { id, name, followed, playcount, favorite } : { id, name },
  }));

/** Whose list it is; `flight`: the best one there, if one is known. */
type From = Pick<HomeInfo, 'home' | 'nearHours'>;

export function toPageConcert(c: any, from: From, flight: Flight | null = null, news: News | null = null): PageConcert {
  return {
    ...basics(c),
    createdAt: c.createdAt,
    ...picture(c),
    delistedAt: c.delistedAt,
    festival: isFestival(c),
    price: lowestPrice(c.ticketLinks, c.eventUrl),
    distanceKm: c.distanceKm,
    near: isCloser(from, c, flight),
    news,
    flight: flight && briefFlight(flight),
    artists: lineup(c),
  };
}

type Basics = Pick<PageConcert, 'id' | 'eventName' | 'dateStart' | 'dateEnd' | 'venue' | 'cityMapping' | 'countryObj' | 'status'>;

/** The same for the calendar: its days, its list and the shared filters. */
export type CalendarConcert = Basics & Pick<PageConcert, 'near' | 'artists'> & { eventUrl: string };

export const toCalendarConcert = (c: any, from: From, flight: Flight | null = null): CalendarConcert => ({
  ...basics(c), eventUrl: c.eventUrl, near: isCloser(from, c, flight), artists: lineup(c),
});

/** For the cards on the page of an artist. */
export type CardConcert = Basics & Pick<PageConcert, 'imageUrl' | 'standIn'>;

export const toCardConcert = (c: any): CardConcert => ({ ...basics(c), ...picture(c) });

/** For those on the page of a country, which has filters of its own. */
export type CountryConcert = CardConcert & Pick<PageConcert, 'artists'> & {
  /** One name for all spellings of the city. */
  city: string;
  /** The headliner. */
  artist: { id: number; name: string; playcount: number };
};

export const toCountryConcert = (c: any): CountryConcert => ({
  ...toCardConcert(c),
  city: c.cityMapping.cityNormalized.normalizedCity,
  artist: c.artist && { id: c.artist.id, name: c.artist.name, playcount: c.artist.playcount },
  artists: lineup(c),
});
