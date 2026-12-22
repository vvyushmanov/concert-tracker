import { formatFlight, formatKm } from '@/lib/distance';

const near = 'font-medium text-green-800 dark:text-green-300';
/** The colour of a distance: green is "closer to home". */
export const distanceColor = (isNear: boolean) => (isNear ? near : 'text-gray-600 dark:text-gray-400');

/** "✈ 4.6 h": the estimated flight time. Nothing where nobody would fly. */
export function FlightTime({ km, className = '' }: { km: number; className?: string }) {
  const flight = formatFlight(km);
  if (!flight) return null;
  return (
    <span className={`whitespace-nowrap ${className}`} title="Estimated flight time">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="inline-block w-3.5 h-3.5 mr-1 align-[-2px]" fill="currentColor">
        <path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" />
      </svg>
      <span className="sr-only">flight, about </span>
      {flight}
    </span>
  );
}

/** "2,690 km from Lisbon · ✈ 4.6 h" for the concert panel and page (#38); nothing without a home city. */
export default function DistanceFromHome({
  concert,
  className = '',
}: {
  concert: { distanceKm: number | null; near: boolean; homeCity: string | null };
  className?: string;
}) {
  const { distanceKm: km, near: isNear, homeCity } = concert;
  if (km === null || !homeCity) return null;
  const text = formatKm(km);
  return (
    <span className={`${className} ${distanceColor(isNear)}`}>
      {text.endsWith('km') ? `${text} from ${homeCity}` : text}
      {formatFlight(km) && <> · <FlightTime km={km} /></>}
    </span>
  );
}
