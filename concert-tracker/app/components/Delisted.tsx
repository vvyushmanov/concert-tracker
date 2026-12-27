import { format } from 'date-fns';
import { Info, TriangleAlert } from 'lucide-react';
import type { SourceLink } from '@/lib/sourceLinks';
import { listed } from '@/lib/trips/view';

/*
 * A concert that vanished from its sources (#92, #349, lib/delisted.ts). An outline and a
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
      className={`inline-flex whitespace-nowrap items-center gap-1 rounded border border-amber-700 dark:border-amber-400 px-1 py-px align-middle text-[11px] font-bold leading-snug text-amber-900 dark:text-amber-200 ${className}`}
    >
      <TriangleAlert aria-hidden="true" strokeWidth={2.5} className="h-3 w-3 flex-none" />
      No longer listed
    </span>
  );
}

interface Listed {
  delistedAt: number | null;
  eventPages: SourceLink[];
  /** The sites that have dropped it. An answer from before #349 doesn't say. */
  goneFrom?: string[];
}

/** For the panel and the concert's page: that nobody lists it any more, or that one site doesn't while another does. */
export function DelistedNotice({ concert: { delistedAt, eventPages, goneFrom = [] }, past, className = '' }: { concert: Listed; past: boolean; className?: string }) {
  const list = goneFrom.length > 1 ? 'list' : 'lists';
  if (delistedAt == null) {
    const still = eventPages.map((p) => p.site).filter((site) => !goneFrom.includes(site));
    if (past || goneFrom.length === 0 || still.length === 0) return null;
    return (
      <div role="note" className={`flex gap-2.5 rounded-lg border border-gray-400 dark:border-gray-500 px-3 py-2.5 text-sm text-gray-900 dark:text-gray-100 ${className}`}>
        <Info aria-hidden="true" className="mt-px h-[18px] w-[18px] flex-none text-gray-600 dark:text-gray-400" />
        <p>{listed(goneFrom)} no longer {list} this concert, {listed(still)} still {still.length === 1 ? 'does' : 'do'}.</p>
      </div>
    );
  }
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
            ? `${goneFrom.length > 0 ? listed(goneFrom) : 'The site it was on'} stopped listing this concert before its date (noticed ${noticed}). It may not have taken place.`
            : `As of ${noticed}, ${goneFrom.length > 0 ? listed(goneFrom) : 'the site it was on'} no longer ${list} this concert. It may be cancelled or moved: check with the venue or ticket shop before you book or travel.`}
        </p>
      </div>
    </div>
  );
}
