import { format } from 'date-fns';

/*
 * A concert that vanished from the source (#92, lib/delisted.ts). An outline and a
 * triangle: a filled amber tint is the user's own "Interested" (ConcertStatus.tsx).
 */

function Warning({ className }: { className: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`${className} flex-none`}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 4 2.8 20h18.4zM12 10v4.5M12 17.4v.1" />
    </svg>
  );
}

/** For a list row. `id`: what the row's button names as its description. */
export function DelistedBadge({ id, className = '' }: { id?: string; className?: string }) {
  return (
    <span
      id={id}
      className={`inline-flex items-center gap-1 rounded border border-amber-700 dark:border-amber-400 px-1 py-px align-middle text-[11px] font-bold uppercase leading-snug tracking-wide text-amber-900 dark:text-amber-200 ${className}`}
    >
      <Warning className="w-3 h-3" />
      No longer listed
    </span>
  );
}

/** For the panel and the concert's page. */
export function DelistedNotice({ delistedAt, past, className = '' }: { delistedAt: number; past: boolean; className?: string }) {
  const noticed = format(new Date(delistedAt * 1000), 'd MMM yyyy');
  return (
    <div
      role="note"
      className={`flex gap-2.5 rounded-lg border border-amber-700 dark:border-amber-400 px-3 py-2.5 text-sm text-gray-900 dark:text-gray-100 ${className}`}
    >
      <Warning className="mt-px w-[18px] h-[18px] text-amber-700 dark:text-amber-400" />
      <div>
        <p className="font-semibold">No longer listed</p>
        <p>
          {past
            ? `concerts-metal.com stopped listing this concert before its date (noticed ${noticed}). It may not have taken place.`
            : `As of ${noticed}, concerts-metal.com no longer lists this concert. It may be cancelled or moved: check with the venue or ticket shop before you book or travel.`}
        </p>
      </div>
    </div>
  );
}
