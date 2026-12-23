'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import { filterPageHref } from '@/lib/concertFilters';
import type { Digest } from '@/lib/newsDigest';
import { useFilterQuery } from './useFilterQuery';

/** Over the list that a message about new concerts opens (#9): what it is, and the way to the whole list. */
export default function DigestBanner({ digest, onList }: { digest: Digest; onList: number }) {
  const total = digest.concertIds.length;
  const query = useFilterQuery();
  /** In the viewer's time zone, so only after mount. */
  const [day, setDay] = useState<string | null>(null);
  useEffect(() => setDay(format(new Date(digest.createdAt * 1000), 'd MMM')), [digest.createdAt]);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-4 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/40 px-4 pt-2.5 pb-1 md:pb-2.5 text-sm text-gray-900 dark:text-gray-100">
      <p className="mr-auto">
        {onList === total ? (
          <><b>{total} new {total === 1 ? 'concert' : 'concerts'}</b> from your notification{day && ` of ${day}`}</>
        ) : (
          <><b>{onList} of the {total} new concerts</b> from your notification{day && ` of ${day}`} {onList === 1 ? 'is' : 'are'} still on your list</>
        )}
      </p>
      {/* A page of its own, so that Back returns here. */}
      <Link href={filterPageHref('/', query)} className="inline-flex min-h-11 md:min-h-8 items-center font-semibold text-blue-800 dark:text-blue-300 underline underline-offset-[3px]">
        Show all concerts
      </Link>
    </div>
  );
}
