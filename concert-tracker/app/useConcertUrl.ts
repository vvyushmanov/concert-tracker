'use client';

/**
 * The state of Concerts, Calendar and Map in the URL: the filters they share
 * (#13), on the list the open concert (#43) and on the calendar the open month
 * (#155). The URL is the single source, so a link shares the view, reload keeps
 * it, and Back undoes the last concert opened.
 *
 * It writes with window.history: Next.js (14.1+) keeps useSearchParams() in
 * step with it and, unlike router.push, doesn't ask the server for the page
 * again (the page is dynamic: that would reload every concert).
 *
 * - Filters replace the current entry: typing in the search box doesn't add
 *   a history entry per letter. So does the month: Back leaves the calendar,
 *   however many months were looked through.
 * - Opening a concert from the list pushes an entry, so Back closes the
 *   drawer. Moving to another concert inside the drawer replaces it. A city or a
 *   country in the drawer (#191) pushes one too: the list with those concerts.
 * - Closing goes back when this page pushed the entry; otherwise (a shared
 *   link opened the drawer) it drops `concert` in place, so the close button
 *   never leaves the site.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { monthKey, parseMonthKey } from '@/lib/concertDates';
import { DEFAULT_FILTERS, filtersToParams, parseFilters, type ConcertFilters } from '@/lib/concertFilters';

export type FilterChange = Partial<ConcertFilters> | ((now: ConcertFilters) => Partial<ConcertFilters>);

/**
 * Marks a history entry this page pushed to open the drawer. Its value is the
 * query the page had before (without `concert`): Back returns to it.
 */
const PANEL_STATE_KEY = 'concertPanel';

/**
 * The entry's query as it was written last; the address can be behind it. Next.js puts the query it
 * has just rendered into the address once more, and by then another letter may have been typed or
 * another country tapped. It leaves our keys in the entry's state as they are.
 */
const QUERY_STATE_KEY = 'concertQuery';

/**
 * Our own keys of the current entry's state: these two and the list's place
 * (app/useListRows.ts). Next.js's keys must not be passed back: with `__NA`
 * set, its patched replaceState treats the call as its own and doesn't update
 * useSearchParams(). It copies them in itself.
 */
function ownState(): Record<string, unknown> {
  const { __NA, __PRIVATE_NEXTJS_INTERNALS_TREE, ...own } = window.history.state ?? {};
  return own;
}

function write(params: URLSearchParams, mode: 'push' | 'replace', state: Record<string, unknown> = mode === 'push' ? {} : ownState()) {
  const qs = params.toString();
  const url = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  const entry = { ...state, [QUERY_STATE_KEY]: qs };
  if (mode === 'replace') return window.history.replaceState(entry, '', url);
  // Back will show what the address of the entry left now says: it must not stay behind.
  const left = currentParams();
  if (left.toString() !== new URLSearchParams(window.location.search).toString()) write(left, 'replace');
  window.history.pushState(entry, '', url);
}

function currentParams(): URLSearchParams {
  return new URLSearchParams(window.history.state?.[QUERY_STATE_KEY] ?? window.location.search);
}

/**
 * The text of a search box: it shows what is typed at once and hands it on. A change from
 * outside (Back, a reset, another box for the same search) is copied in. That one is what was
 * written last: `q`, as rendered, can be a few letters behind someone who types fast (#199).
 */
export function useSearchText(q: string, onSearch: (q: string) => void): [string, (typed: string) => void] {
  const [typed, setTyped] = useState(q);
  useEffect(() => {
    const now = parseFilters(currentParams()).q;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- what was written last is in window.history, which a render must not read
    setTyped((t) => (t.trim() === now.trim() ? t : now));
  }, [q]);
  return [
    typed,
    (text) => {
      setTyped(text);
      onSearch(text);
    },
  ];
}

export function useConcertUrl() {
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);
  const concertId = useMemo(() => {
    const n = Number(searchParams.get('concert'));
    return Number.isInteger(n) && n > 0 ? n : null;
  }, [searchParams]);

  /** The calendar's month as its first day; null (the current one) without a month in the URL, or with a wrong one. */
  const month = useMemo(() => parseMonthKey(searchParams.get('month')), [searchParams]);

  /*
   * The page takes taps a moment before Next.js starts to listen to window.history (an
   * effect of its router, so after ours). A change made in between is in the URL and
   * nowhere else, and the list would ignore it: write it once more when Next.js listens.
   */
  const rendered = useRef(searchParams);
  useEffect(() => {
    const timer = setTimeout(() => {
      const now = currentParams();
      if (now.toString() !== rendered.current.toString()) write(now, 'replace');
    });
    return () => clearTimeout(timer);
  }, []);

  /**
   * Change some filters; the rest stay as they were written last. That can be
   * ahead of the last render (Next.js updates useSearchParams a moment later):
   * a change that depends on the other filters is a function of the current ones.
   */
  const setFilters = useCallback((change: FilterChange) => {
    const params = currentParams();
    const now = parseFilters(params);
    write(filtersToParams({ ...now, ...(typeof change === 'function' ? change(now) : change) }, params), 'replace');
  }, []);

  /** Open another month, given the one in the URL now (see setFilters). Null is the current one: it has no key. */
  const setMonth = useCallback((change: (now: Date | null) => Date | null) => {
    const p = currentParams();
    const next = change(parseMonthKey(p.get('month')));
    if (next) p.set('month', monthKey(next));
    else p.delete('month');
    write(p, 'replace');
  }, []);

  /** Open a concert: from the list (a new history entry) or inside the drawer (in place). */
  const openConcert = useCallback((id: number) => {
    const p = currentParams();
    const wasOpen = p.has('concert');
    const before = p.toString();
    p.set('concert', String(id));
    if (wasOpen) write(p, 'replace');
    else write(p, 'push', { ...ownState(), [PANEL_STATE_KEY]: before });
  }, []);

  const closeConcert = useCallback(() => {
    const p = currentParams();
    p.delete('concert');
    // Back, when it leads to the very same view. If the filters changed while
    // the drawer was open, Back would undo them: drop `concert` in place.
    if (window.history.state?.[PANEL_STATE_KEY] === p.toString()) {
      window.history.back();
      return;
    }
    const { [PANEL_STATE_KEY]: _, ...rest } = ownState();
    write(p, 'replace', rest);
  }, []);

  /** The list with these filters and no others, from its top. A new entry: Back has the concert that led here. */
  const showInList = useCallback((filters: Partial<ConcertFilters>) => {
    write(filtersToParams({ ...DEFAULT_FILTERS, ...filters }), 'push');
    window.scrollTo(0, 0);
  }, []);

  return { filters, concertId, month, setFilters, setMonth, openConcert, closeConcert, showInList };
}
