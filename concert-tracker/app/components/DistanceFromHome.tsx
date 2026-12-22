import { format } from 'date-fns';
import { ExternalLink, Ticket } from 'lucide-react';
import type { ReactNode } from 'react';
import { concertDay, lastDay } from '@/lib/concertDates';
import { formatFlight, formatKm } from '@/lib/distance';
import { euros, flightDays, flightPrice, flightTime, flightWays, searchDays, searchUrl, type FlightBrief, type FlightInfo } from '@/lib/flights/view';

const near = 'font-medium text-green-800 dark:text-green-300';
/** The colour of a distance: green is "closer to home". */
export const distanceColor = (isNear: boolean) => (isNear ? near : 'text-gray-600 dark:text-gray-400');

const Plane = ({ className = '' }: { className?: string }) => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className={`inline-block w-3.5 h-3.5 align-[-2px] ${className}`} fill="currentColor">
    <path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" />
  </svg>
);

/** A price that opens the same trip on Aviasales. */
function SearchLink({ href, title, className, children }: { href: string; title?: string; className: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      className={`${className} underline decoration-gray-400 decoration-dotted underline-offset-4 hover:decoration-solid hover:decoration-current`}
    >
      {children}
      <span className="sr-only">, search on Aviasales</span>
    </a>
  );
}

const PRICE_TITLE = (f: FlightBrief) =>
  f.live ? 'Round trip, on sale for the days of the concert' : f.fits ? 'Round trip for the days of the concert, seen lately' : 'Round trip for other days';

/**
 * "✈ ~4.6 h" worked out from the distance; "✈ 4.2 h · €146" with a real flight
 * (#39): the longer way, and the price there and back. Nothing where nobody would fly.
 * `linked`: the price opens the search. Not in the small rows of a phone, where a
 * finger that means the concert would hit it: the panel has the link there.
 */
export function FlightTime({ km, flight, linked = false }: { km: number; flight?: FlightBrief | null; linked?: boolean }) {
  const estimate = formatFlight(km);
  if (!flight && !estimate) return null;
  return (
    <span className="whitespace-nowrap">
      <Plane className="mr-1" />
      <span className="sr-only">flight, </span>
      <span title={flight ? 'The longer way, waits included' : 'Estimated from the distance, non-stop'}>{flight ? flightTime(flight) : `~${estimate}`}</span>
      {flight && (
        <>
          {' · '}
          <span className="sr-only">round trip </span>
          {linked ? (
            // Above the button that covers the row.
            <SearchLink href={flight.search} title={`${PRICE_TITLE(flight)}. Search on Aviasales`} className="relative z-[1] -ml-1 pl-1 py-1.5 font-medium text-gray-900 dark:text-gray-100">
              {flightPrice(flight)}
            </SearchLink>
          ) : (
            <span title={PRICE_TITLE(flight)} className="font-medium text-gray-900 dark:text-gray-100">
              {flightPrice(flight)}
            </span>
          )}
        </>
      )}
    </span>
  );
}

/** "Closer to home" is by distance. Not green when the real flight takes longer than that. */
export const looksNear = (c: { near: boolean; flight?: FlightBrief | null }) => c.near && !c.flight?.slow;

/** The ticket price. Always with its icon: next to a flight time, a bare price reads as the flight's. */
export function TicketPrice({ price }: { price: string }) {
  return (
    <span className="whitespace-nowrap" title="The cheapest ticket">
      <Ticket aria-hidden="true" className="inline-block w-3.5 h-3.5 mr-1 align-[-2px]" />
      <span className="sr-only">ticket from </span>
      {price}
    </span>
  );
}

/** "2,690 km from Lisbon · ✈ ~4.6 h" for the concert panel and page (#38); nothing without a home city. */
export default function DistanceFromHome({
  concert,
  className = '',
}: {
  concert: { distanceKm: number | null; near: boolean; homeCity: string | null; flights?: FlightInfo | null };
  className?: string;
}) {
  const { distanceKm: km, near: isNear, homeCity } = concert;
  if (km === null || !homeCity) return null;
  const text = formatKm(km);
  return (
    <span className={`${className} ${distanceColor(isNear)}`}>
      {text.endsWith('km') ? `${text} from ${homeCity}` : text}
      {/* A real flight has a block of its own (FlightDetails). */}
      {formatFlight(km) && !concert.flights?.flight && (
        <span className="font-normal text-gray-600 dark:text-gray-400">
          {' · '}
          <FlightTime km={km} />
        </span>
      )}
    </span>
  );
}

/** Beyond this the ride from the airport is worth a word. */
const FAR_AIRPORT_KM = 40;
const date = (unix: number) => format(new Date(unix * 1000), 'd MMM');

/** The flight in the concert panel and page (#39). Null without anything to say: check with hasFlightDetails(). */
export const hasFlightDetails = (flights: FlightInfo | null | undefined): flights is FlightInfo => !!flights && (flights.flight !== null || flights.noneCheckedAt !== null);

export function FlightDetails({ flights, concert }: { flights: FlightInfo; concert: { dateStart: number; dateEnd: number } }) {
  const { flight: f, noneCheckedAt } = flights;
  const small = 'block text-sm text-gray-600 dark:text-gray-400';
  // First what is known about the concert's own days: a price for others is a hint only.
  const none = noneCheckedAt !== null && (
    <>
      No flights found for the concert&apos;s days <small className={small}>Checked on {date(noneCheckedAt)}</small>
    </>
  );
  if (!f) return none;
  const DAY = 86_400;
  const own = searchUrl(f.from, f.to, f.outDay, f.backDay);
  const [out, back] = f.fits ? [f.outDay, f.backDay] : [concert.dateStart - DAY, lastDay(concert) + DAY];
  // What others found has a day only, midnight UTC; our own search a time.
  const seen = f.live ? `price checked on ${date(f.pricedAt)}` : `price seen on ${format(concertDay(f.pricedAt), 'd MMM')}`;
  return (
    <>
      {f.fits ? (
        <>
          <SearchLink href={own} className="py-1 font-semibold">
            {flightPrice(f)}
          </SearchLink>{' '}
          round trip
        </>
      ) : (
        <>
          {none || <>No price for the concert&apos;s days</>}
          <small className={`${small} mt-1`}>
            Other days:{' '}
            <SearchLink href={own} className="py-1">
              {euros(f.price)}
            </SearchLink>{' '}
            round trip, {flightDays(f)}
          </small>
        </>
      )}
      <small className={small}>
        {f.fromCity} ({f.from}) – {f.toCity} ({f.to}){f.airline && ` · ${f.airline}`}
      </small>
      <small className={small}>{flightWays(f)}</small>
      {f.toKm > FAR_AIRPORT_KM && <small className={small}>The airport is {f.toKm} km from the city</small>}
      <small className={small}>
        {f.fits ? `${flightDays(f)} · ${seen}` : `P${seen.slice(1)}`}
        {!f.live && ', may have changed'}
      </small>
      {f.fits && noneCheckedAt !== null && <small className={small}>On {date(noneCheckedAt)} none were on sale for the concert&apos;s days</small>}
      <a
        href={searchUrl(f.from, f.to, out, back)}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-1 inline-flex items-center gap-1.5 min-h-[32px] text-sm font-semibold text-blue-700 dark:text-blue-300 hover:underline"
      >
        Search {searchDays(out, back)} on Aviasales
        <ExternalLink aria-hidden="true" className="w-4 h-4" />
      </a>
    </>
  );
}
