import { formatFlight, formatKm } from '@/lib/distance';

/** "2,690 km from Lisbon · ≈ 4.6 h flight" for the concert panel and page (#38); nothing without a home city. */
export default function DistanceFromHome({
  concert,
  className = '',
}: {
  concert: { distanceKm: number | null; near: boolean; homeCity: string | null };
  className?: string;
}) {
  const { distanceKm: km, near, homeCity } = concert;
  if (km === null || !homeCity) return null;
  const flight = formatFlight(km);
  const text = formatKm(km);
  return (
    <span className={`${className} ${near ? 'font-semibold text-green-800 dark:text-green-300' : 'text-gray-600 dark:text-gray-400'}`}>
      {text.endsWith('km') ? `${text} from ${homeCity}` : text}
      {flight && ` · ${flight} flight`}
    </span>
  );
}
