/** The days and the concerts of a trip, to look at only (#221). */
import Link from 'next/link';
import { Music } from 'lucide-react';
import DayStrip from '@/app/components/DayStrip';
import type { SeenConcert } from '@/lib/trips/friends';
import { daysOf, type TripDays } from '@/lib/trips/rules';
import { dayText } from '@/lib/trips/view';

const quiet = 'text-sm text-gray-600 dark:text-gray-400';
const MARK = { NONE: null, INTERESTED: 'You are interested', GOING: 'You are going' } as const;

export default function ConcertList({ days, concerts }: { days: TripDays; concerts: SeenConcert[] }) {
  return (
    <div className="min-w-0">
      <DayStrip out={days.out} back={days.back} busy={concerts.flatMap(daysOf)} />
      {concerts.length > 0 && (
        <ol aria-label="Concerts" className="mt-4 grid gap-2">
          {concerts.map((c) => (
            <li key={c.id} className="flex gap-3 rounded-xl bg-white p-4 dark:bg-gray-800">
              <Music aria-hidden="true" className="mt-0.5 h-5 w-5 flex-none text-red-700 dark:text-red-400" />
              <div className="min-w-0 break-words">
                <p className="text-sm font-medium">{dayText(c.day)}{c.last > c.day && ` – ${dayText(c.last)}`}</p>
                <Link href={`/concerts/${c.id}`} prefetch={false} className="font-semibold underline decoration-gray-400 decoration-1 underline-offset-4 hover:decoration-current">{c.who}</Link>
                <p className={quiet}>{c.city.name} · {c.venue}</p>
                {c.what && <p className={quiet}>{c.what}</p>}
                {MARK[c.status] && <p className="text-sm font-medium">{MARK[c.status]}</p>}
                {c.delisted && <p className="text-sm text-red-700 dark:text-red-400">No longer listed at the source, it may be cancelled</p>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
