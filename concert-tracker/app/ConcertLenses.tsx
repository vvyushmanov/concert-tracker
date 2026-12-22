'use client';

/**
 * The lenses above the filter bar (#45): one tap for each question users bring
 * to the page. Each card shows how many concerts it would leave, with the
 * search and the other filters as they are.
 */

import { formatKmForHours } from '@/lib/distance';
import Link from 'next/link';
import type { Lens } from '@/lib/concertFilters';

export interface LensContext {
  /** The user's home city; without one, "Closer to home" leads to the settings. */
  homeCity: string | null;
  nearHours: number;
  /** The previous visit, "14 Dec"; null on a first visit (and before mount). */
  since: string | null;
  /** The user has just marked the new ones as seen. */
  allSeen: boolean;
}

/** What a lens leaves in the list, for its card and for the status line. */
export function lensText(lens: Lens, { homeCity, nearHours, since, allSeen }: LensContext): string {
  switch (lens) {
    case 'soon':
      return 'next 30 days';
    case 'near':
      return `within ${formatKmForHours(nearHours)} of ${homeCity}`;
    case 'saved':
      return 'interested or going';
    case 'new':
      if (allSeen) return 'all seen';
      return since ? `added since your last visit, ${since}` : 'added since your last visit';
  }
}

const LENS_CARDS: { key: Lens; title: string; icon: string }[] = [
  { key: 'soon', title: 'Coming up', icon: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 10h18M8 3v4M16 3v4' },
  { key: 'near', title: 'Closer to home', icon: 'm3 11 9-8 9 8M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5M10 21v-6h4v6' },
  { key: 'saved', title: 'Saved', icon: 'm12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z' },
  { key: 'new', title: 'New', icon: 'M10 4l1.8 5.2L17 11l-5.2 1.8L10 18l-1.8-5.2L3 11l5.2-1.8zM18.5 14.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z' },
];
const CLOSE = 'M6 6l12 12M18 6 6 18';

interface ConcertLensesProps {
  active: Lens | null;
  counts: Record<Lens, number>;
  context: LensContext;
  onToggle: (lens: Lens) => void;
}

const card =
  'relative flex flex-wrap items-center md:items-baseline content-center gap-x-1 md:gap-x-2 min-h-12 pl-2.5 md:pl-3.5 pr-5 md:pr-11 py-2 text-left rounded-xl border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const cardOff = 'bg-white dark:bg-gray-800 border-gray-300 dark:border-gray-600 hover:border-gray-900 dark:hover:border-gray-200';
const cardOn = 'bg-red-50 dark:bg-red-950 border-red-700 dark:border-red-400 ring-1 ring-inset ring-red-700 dark:ring-red-400';
// On a phone the count, the name and the × share one line, down to 360 px.
const heading = 'font-semibold max-md:text-sm max-md:tracking-tight max-[379px]:text-[13px]';

function CardIcon({ d, className }: { d: string; className: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`absolute top-1/2 -translate-y-1/2 right-1.5 md:right-3.5 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}

export default function ConcertLenses({ active, counts, context, onToggle }: ConcertLensesProps) {
  return (
    <div
      role="group"
      aria-label="Quick views"
      className="grid grid-cols-2 lg:grid-cols-4 gap-2 md:gap-2.5 mb-2 md:mb-3"
    >
      {LENS_CARDS.map(({ key, title, icon }) => {
        if (key === 'near' && !context.homeCity) {
          return (
            <Link key={key} href="/settings" className={`${card} ${cardOff} border-dashed`}>
              <span className={heading}>{title}</span>
              <span className="basis-full text-[13px] text-gray-700 dark:text-gray-300 underline underline-offset-2">Set your home city</span>
              <CardIcon d={icon} className="w-5 h-5 text-gray-600 dark:text-gray-400 max-md:hidden" />
            </Link>
          );
        }
        const on = active === key;
        const news = key === 'new' && counts.new > 0;
        return (
          <button key={key} type="button" data-lens={key} aria-pressed={on} onClick={() => onToggle(key)} className={`${card} ${on ? cardOn : cardOff}`}>
            <b className={`text-xl md:text-2xl leading-none tabular-nums max-md:tracking-tight ${on ? 'text-red-700 dark:text-red-400' : news ? 'text-blue-800 dark:text-blue-300' : ''}`}>
              {counts[key]}
              {/* The colour of the markers on the rows: something is waiting here. */}
              {news && !on && <span aria-hidden="true" className="inline-block w-2 h-2 ml-1 rounded-full bg-blue-700 dark:bg-blue-400 align-super" />}
            </b>
            <span className={heading}>{title}</span>
            <small className="basis-full text-[13px] text-gray-600 dark:text-gray-400 max-md:hidden">{lensText(key, context)}</small>
            {on ? (
              <CardIcon d={CLOSE} className="w-3.5 h-3.5 md:w-5 md:h-5 text-red-700 dark:text-red-400" />
            ) : (
              <CardIcon d={icon} className="w-5 h-5 text-gray-600 dark:text-gray-400 max-md:hidden" />
            )}
          </button>
        );
      })}
    </div>
  );
}
