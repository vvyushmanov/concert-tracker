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

/** The venue in Google Maps, on a phone in its app; null when nobody knows the venue. */
export function venueMapUrl({ venue, postalCode, cityMapping, countryObj }: ConcertPlaceFacts): string | null {
  if (NO_VENUE.test(normalizeText(venue).trim())) return null;
  const query = [venue, [postalCode, cityMapping.originalCity].filter(Boolean).join(' '), countryObj?.name].filter(Boolean).join(', ');
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query })}`;
}

/** The calendar, open at the month the concert starts in. */
export const calendarHref = (dateStart: number): string => `/calendar?month=${monthKey(concertDay(dateStart))}`;

/** The list with these filters and no others. */
export const listHref = (filters: Partial<ConcertFilters>): string => `/?${filtersToParams({ ...DEFAULT_FILTERS, ...filters })}`;

const countryFilter = (c: ConcertPlaceFacts): Partial<ConcertFilters> => (c.countryObj ? { cc: [c.countryObj.code.toLowerCase()] } : {});
/** The concerts in its city, in its country: other ones have a Frankfurt, too. */
export const inItsCity = (c: ConcertPlaceFacts): Partial<ConcertFilters> => ({ city: c.cityMapping.originalCity, ...countryFilter(c) });
export const inItsCountry = countryFilter;
