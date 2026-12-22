import { format } from 'date-fns';
import { TriangleAlert } from 'lucide-react';

/*
 * A concert that vanished from the source (#92, lib/delisted.ts). An outline and a
 * triangle: a filled amber tint is the user's own "Interested" (ConcertStatus.tsx).
 *
 * Test `delistedAt` with `!= null`: during a rollout, or in a tab left open after going
 * back to the image before this, the API's answer doesn't have the field.
 */

/** For a list row. `id`: what the row's button names as its description. */
export function DelistedBadge({ id, className = '' }: { id?: string; className?: string }) {
  return (
    <span
      id={id}
      className={`inline-flex items-center gap-1 rounded border border-amber-700 dark:border-amber-400 px-1 py-px align-middle text-[11px] font-bold uppercase leading-snug tracking-wide text-amber-900 dark:text-amber-200 ${className}`}
    >
      <TriangleAlert aria-hidden="true" strokeWidth={2.5} className="h-3 w-3 flex-none" />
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
      <TriangleAlert aria-hidden="true" className="mt-px h-[18px] w-[18px] flex-none text-amber-700 dark:text-amber-400" />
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
