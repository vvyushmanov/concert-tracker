import { format } from 'date-fns';
import { ExternalLink, Ticket } from 'lucide-react';
import { concertDay, lastDay } from '@/lib/concertDates';
import { formatFlight, formatKm } from '@/lib/distance';
import { flightDays, flightPrice, flightTime, flightWays, searchUrl, type FlightBrief, type FlightInfo } from '@/lib/flights/view';

const near = 'font-medium text-green-800 dark:text-green-300';
/** The colour of a distance: green is "closer to home". */
export const distanceColor = (isNear: boolean) => (isNear ? near : 'text-gray-600 dark:text-gray-400');

const Plane = ({ className = '' }: { className?: string }) => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className={`inline-block w-3.5 h-3.5 align-[-2px] ${className}`} fill="currentColor">
    <path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" />
  </svg>
);

/**
 * "✈ 4.6 h": how long the flight takes, the longer way of a real one (#39) or
 * worked out from the distance. Nothing where nobody would fly. Green, for
 * "closer to home", speaks of the distance: a real flight stays neutral.
 */
export function FlightTime({ km, flight, near: isNear = false, className = '' }: { km: number; flight?: FlightBrief | null; near?: boolean; className?: string }) {
  const time = flight ? flightTime(flight) : formatFlight(km);
  if (!time) return null;
  return (
    <span
      className={`whitespace-nowrap ${distanceColor(isNear && !flight)} ${className}`}
      title={flight ? 'The longer way of a real flight, waits included' : 'Estimated flight time, non-stop'}
    >
      <Plane className="mr-1" />
      <span className="sr-only">flight, {flight ? '' : 'about '}</span>
      {time}
    </span>
  );
}

/** "~€141", there and back. With `icon` where it doesn't follow the flight time. */
export function FlightPrice({ flight, icon = false }: { flight: FlightBrief; icon?: boolean }) {
  return (
    <span className="whitespace-nowrap" title={flight.live ? 'Round trip for the days of the concert' : 'Round trips others found lately'}>
      {icon && <Plane className="mr-1" />}
      <span className="sr-only">round trip </span>
      {flightPrice(flight)}
    </span>
  );
}

/** The ticket price; with an icon where a flight price stands next to it. */
export function TicketPrice({ price, icon }: { price: string; icon: boolean }) {
  return (
    <span className="whitespace-nowrap">
      {icon && <Ticket aria-hidden="true" className="inline-block w-3.5 h-3.5 mr-1 align-[-2px]" />}
      <span className="sr-only">{icon ? 'ticket from ' : 'from '}</span>
      {price}
    </span>
  );
}

/** "2,690 km from Lisbon · ✈ 4.6 h" for the concert panel and page (#38); nothing without a home city. */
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
      {formatFlight(km) && !concert.flights?.flight && <> · <FlightTime km={km} near={isNear} /></>}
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
  if (!f) return <>No flights found for these days <small className={small}>Checked on {date(noneCheckedAt!)}</small></>;
  const DAY = 86_400;
  const url = f.fits ? searchUrl(f.from, f.to, f.outDay, f.backDay) : searchUrl(f.from, f.to, concert.dateStart - DAY, lastDay(concert) + DAY);
  return (
    <>
      <b className="font-semibold">{flightPrice(f)}</b> round trip, {f.fromCity} <span className="whitespace-nowrap">({f.from})</span> – {f.toCity}{' '}
      <span className="whitespace-nowrap">({f.to})</span>
      <small className={small}>
        {flightWays(f)}
        {f.airline && ` · ${f.airline}`}
      </small>
      {f.toKm > FAR_AIRPORT_KM && <small className={small}>The airport is {f.toKm} km from the city</small>}
      <small className={small}>
        {flightDays(f)} · {f.live ? 'on sale' : 'price seen'} on {date(f.pricedAt)}
      </small>
      {!f.fits && <small className={small}>These are not the concert&apos;s days: take it as a guide</small>}
      {noneCheckedAt !== null && <small className={small}>For the concert&apos;s days none were found on {date(noneCheckedAt)}</small>}
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-1 inline-flex items-center gap-1.5 min-h-[32px] text-sm font-semibold text-blue-700 dark:text-blue-300 hover:underline"
      >
        Search on Aviasales
        <ExternalLink aria-hidden="true" className="w-4 h-4" />
      </a>
    </>
  );
}
