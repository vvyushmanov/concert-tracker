/** The days of a trip in a row (#216): those with a concert red, the weekends darker. */
import { concertDay, DAY_SECONDS as DAY } from '@/lib/concertDates';
import { isWeekend, type TripDays } from '@/lib/trips/rules';
import { dayText, daysText, listed } from '@/lib/trips/view';

/** Longer than this goes over two lines. */
const ONE_LINE = 10;

export default function DayStrip({ out, back, busy }: TripDays & { busy: number[] }) {
  const days = Array.from({ length: (back - out) / DAY + 1 }, (_, i) => out + i * DAY);
  const on = new Set(busy);
  const shown = days.filter((d) => on.has(d));
  return (
    <div
      role="img"
      aria-label={`${daysText({ out, back })}, ${shown.length > 0 ? `concerts on ${listed(shown.map(dayText))}` : 'no concerts'}`}
      className="grid gap-1 tabular-nums"
      style={{ gridTemplateColumns: `repeat(${days.length > ONE_LINE ? Math.ceil(days.length / 2) : days.length}, minmax(0, 34px))` }}
    >
      {days.map((d) => (
        <span
          key={d}
          className={`rounded py-1 text-center text-xs font-semibold ${
            on.has(d) ? 'bg-red-700 text-white' : isWeekend(d) ? 'bg-gray-200 text-gray-800 dark:bg-gray-600 dark:text-gray-100' : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'
          }`}
        >
          {concertDay(d).getDate()}
        </span>
      ))}
    </div>
  );
}
