/**
 * The facts of a concert as links (#191), in the panel and on the page: an artist leads to their
 * page, the day to its month in the calendar, the venue to Google Maps, the city and the country to
 * the concerts there. Those lists start with no other filter: what was chosen before is one Back away.
 */
import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { Fragment, type MouseEvent, type ReactNode } from 'react';
import { format } from 'date-fns';
import { concertDay } from '@/lib/concertDates';
import type { ConcertFilters } from '@/lib/concertFilters';
import { calendarHref, inItsCity, inItsCountry, listHref, venueMapUrl, type ConcertPlaceFacts } from '@/lib/concertLinks';

/** A thin solid line under text of the usual colour; a dotted one is a price (DistanceFromHome.tsx). */
const thinLine =
  'rounded-sm underline decoration-1 decoration-gray-400 dark:decoration-gray-500 underline-offset-4 hover:decoration-current focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

/** The same, taller for a finger: the padding moves nothing. */
export const quietLink = `py-1.5 ${thinLine}`;

/** Shows other concerts in a list that is on the page already. */
export type ShowInList = (filters: Partial<ConcertFilters>) => void;

/** A click for this tab: with a key held it opens another one, and the browser does that. */
const plainClick = (e: MouseEvent) => !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);

function ListLink({ filters, onShow, title, children }: { filters: Partial<ConcertFilters>; onShow?: ShowInList; title: string; children: ReactNode }) {
  return (
    <Link
      href={listHref(filters)}
      prefetch={false}
      title={title}
      className={quietLink}
      onClick={(e) => {
        if (!onShow || !plainClick(e)) return;
        e.preventDefault();
        onShow(filters);
      }}
    >
      {children}
    </Link>
  );
}

/** The names of a title, each a link: "A · B · C +2". One without an id stays text. Big enough as they are: padding would reach into the next line's names. */
export function ArtistLinks({ names, artists, max }: { names: string[]; artists: { artistId: number; artist: { name: string } }[]; max: number }) {
  const ids = new Map(artists.map((a) => [a.artist.name, a.artistId]));
  return (
    <>
      {names.slice(0, max).map((name, i) => (
        <Fragment key={name}>
          {i > 0 && ' · '}
          {ids.has(name) ? (
            <Link href={`/artists/${ids.get(name)}`} prefetch={false} className={thinLine}>
              {name}
            </Link>
          ) : (
            name
          )}
        </Fragment>
      ))}
      {names.length > max && ` +${names.length - max}`}
    </>
  );
}

export function DateLink({ dateStart, children }: { dateStart: number; children: ReactNode }) {
  return (
    <Link href={calendarHref(dateStart)} prefetch={false} title={`${format(concertDay(dateStart), 'MMMM yyyy')} in the calendar`} className={quietLink}>
      {children}
    </Link>
  );
}

/** The venue, and under it the city and the country: on a phone, links to different places are not side by side. */
export function PlaceLinks({ concert, onShowInList }: { concert: ConcertPlaceFacts; onShowInList?: ShowInList }) {
  const { venue, postalCode, cityMapping, countryObj } = concert;
  const map = venueMapUrl(concert);
  return (
    <>
      {map ? (
        <a href={map} target="_blank" rel="noopener noreferrer" title="Open in Google Maps" className={quietLink}>
          {venue}
          <ExternalLink aria-hidden="true" className="ml-1.5 inline-block h-3.5 w-3.5 align-[-1px] text-gray-500 dark:text-gray-400" />
          <span className="sr-only">, open in Google Maps</span>
        </a>
      ) : (
        venue
      )}
      <span className="mt-1 block">
        <ListLink filters={inItsCity(concert)} onShow={onShowInList} title={`Your concerts in ${cityMapping.originalCity}`}>
          {cityMapping.originalCity}
        </ListLink>
        {countryObj && (
          <>
            {', '}
            <ListLink filters={inItsCountry(concert)} onShow={onShowInList} title={`Your concerts in ${countryObj.name}`}>
              {countryObj.name}
            </ListLink>
          </>
        )}
        {postalCode && <span className="ml-2 text-sm text-gray-600 dark:text-gray-400">{postalCode}</span>}
      </span>
    </>
  );
}
