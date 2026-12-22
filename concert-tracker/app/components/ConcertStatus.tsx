'use client';

/**
 * The user's mark on a concert (#35): a star for Interested, a ticket for
 * Going, always with the word next to it. `StatusButtons` sets it, and
 * `StatusBadge` shows it where it can't be changed.
 */

import {
  isSaved,
  nextStatus,
  SAVED_STATUSES,
  STATUS_LABEL,
  type ConcertStatus,
  type SavedStatus,
} from '@/lib/concertStatus';

const PATHS: Record<SavedStatus, string> = {
  INTERESTED: 'm12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
  GOING: 'M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z',
};
/** Filled: drawn without a stroke, which would close the ticket's notches and tear line. */
const FILLED: Record<SavedStatus, string> = {
  INTERESTED: 'm12 1.8 3.2 6.5 7.2 1-5.2 5.1 1.2 7.1L12 18.1l-6.4 3.4 1.2-7.1-5.2-5.1 7.2-1z',
  GOING:
    'M2 7.5A2.5 2.5 0 0 0 4.5 5h15A2.5 2.5 0 0 0 22 7.5v2.6a2 2 0 0 0 0 3.8v2.6a2.5 2.5 0 0 0-2.5 2.5h-15A2.5 2.5 0 0 0 2 16.5v-2.6a2 2 0 0 0 0-3.8z' +
    'M13.6 7.5h1.8v2.2h-1.8zM13.6 10.9h1.8v2.2h-1.8zM13.6 14.3h1.8v2.2h-1.8z',
};
/** The outlined ticket's tear line. */
const TEAR = 'M14.5 8.5v1M14.5 11.5v1M14.5 14.5v1';

/** The filled icon as markup, for Leaflet's HTML strings. */
export function statusSvg(status: SavedStatus, size: number, color: string): string {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" fill="${color}" fill-rule="evenodd" style="display:inline-block;vertical-align:-2px"><path d="${FILLED[status]}"/></svg>`;
}

export function StatusIcon({ status, filled = false, className = 'w-5 h-5' }: { status: SavedStatus; filled?: boolean; className?: string }) {
  if (filled) {
    return (
      <svg aria-hidden="true" viewBox="0 0 24 24" className={`${className} flex-none`} fill="currentColor" fillRule="evenodd">
        <path d={FILLED[status]} />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`${className} flex-none`}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATHS[status]} />
      {status === 'GOING' && <path d={TEAR} />}
    </svg>
  );
}

/** One look for a set mark everywhere: Interested is a tint, Going is solid, as the firmer of the two. */
const FILL_ON: Record<SavedStatus, string> = {
  INTERESTED:
    'bg-amber-100 border-amber-600 text-amber-900 hover:bg-amber-200 dark:bg-amber-950 dark:border-amber-500 dark:text-amber-200 dark:hover:bg-amber-900',
  GOING: 'bg-red-700 border-red-700 text-white hover:bg-red-800 dark:bg-red-400 dark:border-red-400 dark:text-gray-950 dark:hover:bg-red-300',
};

interface StatusButtonsProps {
  status: ConcertStatus;
  onChange: (next: ConcertStatus) => void;
  /** Which concert, for screen readers: "Amorphis, Berlin, 12 Mar". */
  concert: string;
  /** `row`: for the list, quiet until set (app/ConcertRow.module.css lays it out). `button`: a full button. `small`: a tight one. */
  variant?: 'row' | 'button' | 'small';
  disabled?: boolean;
  className?: string;
}

const SHAPE = {
  row: 'rounded-lg border text-[11px] leading-none tracking-tight',
  button: 'min-h-11 px-4 gap-2 rounded-lg border text-sm font-semibold',
  small: 'min-h-9 px-2.5 gap-1.5 rounded-lg border text-xs font-semibold',
};

/** Two toggles, one tap each: set a mark, move to it from the other, or tap it again to clear it. */
export function StatusButtons({ status, onChange, concert, variant = 'button', disabled, className = 'flex flex-wrap gap-2' }: StatusButtonsProps) {
  return (
    <div role="group" aria-label={`Your plan for ${concert}`} className={className}>
      {SAVED_STATUSES.map((s) => {
        const on = status === s;
        const color = on
          ? `${FILL_ON[s]} font-semibold`
          : variant === 'row'
            ? // Two on every row: as light as AA allows on the row's backgrounds.
              'border-transparent text-[#626976] dark:text-gray-400 hover:bg-gray-200 hover:text-gray-900 dark:hover:bg-gray-700 dark:hover:text-gray-100'
            : 'border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 hover:border-gray-500';
        return (
          <button
            key={s}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            aria-label={`${STATUS_LABEL[s]}: ${concert}`}
            onClick={() => onChange(nextStatus(status, s))}
            className={`inline-flex items-center transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${SHAPE[variant]} ${color}`}
          >
            <StatusIcon status={s} filled={on} className={variant === 'button' ? 'w-5 h-5' : 'w-4 h-4'} />
            <span>{STATUS_LABEL[s]}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The mark as a label; nothing when there is none. */
export function StatusBadge({ status, className = '' }: { status: ConcertStatus; className?: string }) {
  if (!isSaved(status)) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-bold ${
        status === 'GOING' ? 'bg-red-700 text-white dark:bg-red-400 dark:text-gray-950' : 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
      } ${className}`}
    >
      <StatusIcon status={status} filled className="w-3.5 h-3.5" />
      {STATUS_LABEL[status]}
    </span>
  );
}
