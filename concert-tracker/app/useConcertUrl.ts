'use client';

/**
 * The concerts page's state in the URL: the filters (#13) and the open
 * concert (#43). The URL is the single source, so a link shares the view,
 * reload keeps it, and Back undoes the last concert opened.
 *
 * It writes with window.history: Next.js (14.1+) keeps useSearchParams() in
 * step with it and, unlike router.push, doesn't ask the server for the page
 * again (the page is dynamic: that would reload every concert).
 *
 * - Filters replace the current entry: typing in the search box doesn't add
 *   a history entry per letter.
 * - Opening a concert from the list pushes an entry, so Back closes the
 *   drawer. Moving to another concert inside the drawer replaces it.
 * - Closing goes back when this page pushed the entry; otherwise (a shared
 *   link opened the drawer) it drops `concert` in place, so the close button
 *   never leaves the site.
 */

import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { filtersToParams, parseFilters, type ConcertFilters } from '@/lib/concertFilters';

/** Marks a history entry this page pushed to open the drawer. */
const PANEL_STATE_KEY = 'concertPanel';

/**
 * Our own keys of the current entry's state. Next.js's keys (`__NA`, its
 * tree) must not be passed back: with `__NA` set, its patched replaceState
 * treats the call as its own and doesn't update useSearchParams(). It copies
 * them in itself.
 */
function ownState(): Record<string, unknown> {
  const s = window.history.state;
  return s && typeof s === 'object' && s[PANEL_STATE_KEY] ? { [PANEL_STATE_KEY]: true } : {};
}

function write(params: URLSearchParams, mode: 'push' | 'replace', state?: Record<string, unknown>) {
  const qs = params.toString();
  const url = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  if (mode === 'push') window.history.pushState(state ?? {}, '', url);
  else window.history.replaceState(state ?? ownState(), '', url);
}

function currentParams(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

export function useConcertUrl() {
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);
  const concertId = useMemo(() => {
    const n = Number(searchParams.get('concert'));
    return Number.isInteger(n) && n > 0 ? n : null;
  }, [searchParams]);

  /** Change some filters; the rest stay as the URL has them now. */
  const setFilters = useCallback((patch: Partial<ConcertFilters>) => {
    const now = currentParams();
    write(filtersToParams({ ...parseFilters(now), ...patch }, now), 'replace');
  }, []);

  /** Open a concert: from the list (a new history entry) or inside the drawer (in place). */
  const openConcert = useCallback((id: number) => {
    const p = currentParams();
    const wasOpen = p.has('concert');
    p.set('concert', String(id));
    if (wasOpen) write(p, 'replace');
    else write(p, 'push', { [PANEL_STATE_KEY]: true });
  }, []);

  const closeConcert = useCallback(() => {
    if (window.history.state?.[PANEL_STATE_KEY]) {
      window.history.back();
      return;
    }
    const p = currentParams();
    p.delete('concert');
    write(p, 'replace');
  }, []);

  return { filters, concertId, setFilters, openConcert, closeConcert };
}
