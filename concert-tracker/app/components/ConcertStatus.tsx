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

export const PATHS: Record<SavedStatus, string> = {
  INTERESTED: 'm12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
  GOING: 'M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z',
};
const FILLED_TICKET =
  'M2 7.5A2.5 2.5 0 0 0 4.5 5h15A2.5 2.5 0 0 0 22 7.5v2.6a2 2 0 0 0 0 3.8v2.6a2.5 2.5 0 0 0-2.5 2.5h-15A2.5 2.5 0 0 0 2 16.5v-2.6a2 2 0 0 0 0-3.8z' +
  'M13.6 7.5h1.8v2.2h-1.8zM13.6 10.9h1.8v2.2h-1.8zM13.6 14.3h1.8v2.2h-1.8z';
/** The ticket's tear line. */
const TEAR = 'M14.5 8.5v1M14.5 11.5v1M14.5 14.5v1';

export function StatusIcon({ status, filled = false, className = 'w-5 h-5' }: { status: SavedStatus; filled?: boolean; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`${className} flex-none`}
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={status === 'GOING' && filled ? 0 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {status === 'GOING' && filled ? (
        // Drawn without a stroke, which would close the notches and the tear line.
        <path fillRule="evenodd" d={FILLED_TICKET} />
      ) : (
        <path d={PATHS[status]} />
      )}
      {status === 'GOING' && !filled && <path d={TEAR} />}
    </svg>
  );
}

const TEXT_ON: Record<SavedStatus, string> = {
  INTERESTED: 'text-amber-700 dark:text-amber-400',
  GOING: 'text-red-700 dark:text-red-400',
};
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
  /** `row`: icon over a small word, for the list. `button`: a full button. `small`: a tight one. */
  variant?: 'row' | 'button' | 'small';
  disabled?: boolean;
  className?: string;
}

const SHAPE = {
  row: 'w-[3.75rem] h-11 flex-col justify-center gap-0.5 rounded-lg text-[11px] leading-none font-medium hover:bg-gray-200 dark:hover:bg-gray-700',
  button: 'min-h-11 px-4 gap-2 rounded-lg border text-sm font-semibold',
  small: 'min-h-9 px-2.5 gap-1.5 rounded-lg border text-xs font-semibold',
};

/** Two toggles, one tap each: set a mark, move to it from the other, or tap it again to clear it. */
export function StatusButtons({ status, onChange, concert, variant = 'button', disabled, className = 'flex flex-wrap gap-2' }: StatusButtonsProps) {
  return (
    <div role="group" aria-label={`Your plan for ${concert}`} className={className}>
      {SAVED_STATUSES.map((s) => {
        const on = status === s;
        const color =
          variant === 'row'
            ? on
              ? TEXT_ON[s]
              : 'text-gray-600 dark:text-gray-400'
            : on
              ? FILL_ON[s]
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
            <StatusIcon status={s} filled={on} className={variant === 'small' ? 'w-4 h-4' : 'w-5 h-5'} />
            <span className={variant === 'row' && on ? 'font-bold' : undefined}>{STATUS_LABEL[s]}</span>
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
