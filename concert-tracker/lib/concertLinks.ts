/** Where the facts of a concert lead (#191): pure functions, no React. The links are in app/components/ConcertLinks.tsx. */
import { concertDay, concertDayKey, DAY_SECONDS, lastDay, monthKey } from './concertDates';
import { DEFAULT_FILTERS, filtersToParams, type ConcertFilters } from './concertFilters';
import { normalizeText } from './concertList';
import type { FlightInfo } from './flights/view';

/** No place: empty, TBD, TBC, "Venue TBA". For a name without case and accents (lib/sameShow.ts has it, too). */
export const NO_VENUE = /^((venue |location )?(t\.?b\.?[acd]\.?|to be (announced|confirmed|determined|defined)))?$/;

export interface ConcertPlaceFacts {
  venue: string;
  postalCode: string | null;
  cityMapping: { originalCity: string };
  countryObj?: { name: string; code: string } | null;
}

const venueKnown = ({ venue }: ConcertPlaceFacts) => !NO_VENUE.test(normalizeText(venue).trim());
/** "Backstein Halle, 80331 München, Germany"; without the venue when nobody knows it. */
export function placeText(c: ConcertPlaceFacts): string {
  return [venueKnown(c) && c.venue, [c.postalCode, c.cityMapping.originalCity].filter(Boolean).join(' '), c.countryObj?.name].filter(Boolean).join(', ');
}

/** Google Maps, on a phone in its app: https://developers.google.com/maps/documentation/urls/get-started */
const maps = (what: 'search' | 'dir', params: Record<string, string>) => `https://www.google.com/maps/${what}/?${new URLSearchParams({ api: '1', ...params })}`;
/** The venue; null when nobody knows it. */
export const venueMapUrl = (c: ConcertPlaceFacts): string | null => (venueKnown(c) ? maps('search', { query: placeText(c) }) : null);
/** The way to the venue, from wherever the user is; null when nobody knows the venue. */
export const routeUrl = (c: ConcertPlaceFacts): string | null => (venueKnown(c) ? maps('dir', { destination: placeText(c) }) : null);
/** Near the venue, or somewhere in the city when nobody knows the venue yet. */
export const hotelsUrl = (c: ConcertPlaceFacts): string => maps('search', { query: `hotels ${venueKnown(c) ? 'near' : 'in'} ${placeText(c)}` });

/** The days one comes and leaves, midnight UTC like a concert's. */
export interface Stay {
  from: number;
  to: number;
}
/** With the flight shown for the concert, from the first night there to the day it leaves; else until the morning after the last show. Not from a day that is over: a festival may have begun. */
export function stayFor(c: { dateStart: number; dateEnd?: number | null; flights?: FlightInfo | null }, today: number): Stay {
  const flight = c.flights?.flight?.fits ? c.flights.flight : null;
  return { from: Math.max(flight?.firstNight ?? flight?.outDay ?? c.dateStart, today), to: flight?.backDay ?? lastDay(c) + DAY_SECONDS };
}
const search = (url: string, { from, to }: Stay, where: Record<string, string>) => `${url}?${new URLSearchParams({ ...where, checkin: concertDayKey(from), checkout: concertDayKey(to) })}`;
/** In the city: Booking.com doesn't know every venue, and then it finds nothing at all. */
export const bookingUrl = (c: ConcertPlaceFacts, stay: Stay): string =>
  search('https://www.booking.com/searchresults.html', stay, { ss: [c.cityMapping.originalCity, c.countryObj?.name].filter(Boolean).join(', ') });
/** Around the venue, or in the city when Airbnb doesn't know it. */
export const airbnbUrl = (c: ConcertPlaceFacts, stay: Stay): string => search('https://www.airbnb.com/s/homes', stay, { query: placeText(c) });

/** Where to look for a bed, on a concert's page and a trip's. `near`: about the venue, when it is known; else about the city. `days`: for these nights. */
export const bedSites = (c: ConcertPlaceFacts, stay: Stay): { name: string; href: string; near: boolean; days: boolean }[] => [
  { name: 'Google Maps', href: hotelsUrl(c), near: true, days: false },
  { name: 'Booking.com', href: bookingUrl(c, stay), near: false, days: true },
  { name: 'Airbnb', href: airbnbUrl(c, stay), near: true, days: true },
];

/** The calendar, open at the month the concert starts in. */
export const calendarHref = (dateStart: number): string => `/calendar?month=${monthKey(concertDay(dateStart))}`;

/** The list with these filters and no others. */
export const listHref = (filters: Partial<ConcertFilters>): string => `/?${filtersToParams({ ...DEFAULT_FILTERS, ...filters })}`;

const countryFilter = (c: ConcertPlaceFacts): Partial<ConcertFilters> => (c.countryObj ? { cc: [c.countryObj.code.toLowerCase()] } : {});
/** The concerts in its city, in its country: other ones have a Frankfurt, too. */
export const inItsCity = (c: ConcertPlaceFacts): Partial<ConcertFilters> => ({ city: c.cityMapping.originalCity, ...countryFilter(c) });
export const inItsCountry = countryFilter;
