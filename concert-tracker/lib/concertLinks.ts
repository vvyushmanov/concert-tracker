/** Where the facts of a concert lead (#191): pure functions, no React. The links are in app/components/ConcertLinks.tsx. */
import { concertDay, monthKey } from './concertDates';
import { DEFAULT_FILTERS, filtersToParams, type ConcertFilters } from './concertFilters';
import { normalizeText } from './concertList';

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

/** The calendar, open at the month the concert starts in. */
export const calendarHref = (dateStart: number): string => `/calendar?month=${monthKey(concertDay(dateStart))}`;

/** The list with these filters and no others. */
export const listHref = (filters: Partial<ConcertFilters>): string => `/?${filtersToParams({ ...DEFAULT_FILTERS, ...filters })}`;

const countryFilter = (c: ConcertPlaceFacts): Partial<ConcertFilters> => (c.countryObj ? { cc: [c.countryObj.code.toLowerCase()] } : {});
/** The concerts in its city, in its country: other ones have a Frankfurt, too. */
export const inItsCity = (c: ConcertPlaceFacts): Partial<ConcertFilters> => ({ city: c.cityMapping.originalCity, ...countryFilter(c) });
export const inItsCountry = countryFilter;
