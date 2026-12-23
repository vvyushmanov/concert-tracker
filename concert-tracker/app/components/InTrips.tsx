/** On a concert: the user's saved trips it is in (#217). */
import Link from 'next/link';
import { Luggage } from 'lucide-react';
import type { TripLink } from '@/lib/trips/saved';
import { daysText, plural } from '@/lib/trips/view';

export default function InTrips({ trips, className = '' }: { trips: TripLink[]; className?: string }) {
  if (trips.length === 0) return null;
  return (
    <div className={`flex gap-2.5 text-sm ${className}`}>
      <Luggage aria-hidden="true" className="mt-3 h-5 w-5 flex-none text-gray-600 dark:text-gray-400" />
      <div className="min-w-0">
        <span className="inline-flex min-h-[44px] items-center">In {trips.length === 1 ? 'your trip' : `${plural(trips.length, 'trip')} of yours`}</span>
        {trips.map((t) => (
          <span key={t.id} className={trips.length > 1 ? 'block' : ''}>
            {' '}
            <Link href={`/trips/${t.id}`} className="inline-flex min-h-[44px] items-center font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">{t.name}</Link>
            <span className="text-gray-600 dark:text-gray-400">, {daysText(t)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
