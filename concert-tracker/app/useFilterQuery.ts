'use client';

import { useEffect, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { filtersToParams, hasFilters, parseFilters } from '@/lib/concertFilters';

const KEY = 'concert-filters';

/** The tab's own memory; a browser that blocks it has none. */
const memory = {
  get: () => {
    try {
      return sessionStorage.getItem(KEY) ?? '';
    } catch {
      return '';
    }
  },
  set: (query: string) => {
    try {
      sessionStorage.setItem(KEY, query);
    } catch {
      // Then the filters hold as long as they are in the URL.
    }
  },
};

/**
 * The filters as a query, for links to Concerts, Calendar and Map (filterPageHref, #13). On those
 * pages it is what the URL says. On the others (an artist, a concert) it is what the last of the
 * three had in this tab. Signing out forgets it: the next user has filters of their own.
 * The concerts of a notification (`?news=`, #9) are a list apart: its filters are not remembered.
 */
export function useFilterQuery(): string {
  const pathname = usePathname();
  const params = useSearchParams();
  const here = hasFilters(pathname) && !params.has('news') ? filtersToParams(parseFilters(params)).toString() : null;
  const [last, setLast] = useState('');

  useEffect(() => {
    if (here !== null) memory.set(here);
    else if (pathname === '/login') memory.set('');
    setLast(memory.get());
  }, [here, pathname]);

  return here ?? last;
}
