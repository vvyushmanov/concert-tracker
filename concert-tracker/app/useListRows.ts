'use client';

import { startTransition, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Rows (or tour cards) the page starts with, and how many each step adds. */
export const LIST_STEP = 50;
/** The next ones are added this far before the end of the list comes into view. */
const AHEAD_PX = 2000;

/** Our key in the state of the history entry: how many rows it had. */
const ROWS_KEY = 'listRows';
const keptRows = (): number | undefined => window.history.state?.[ROWS_KEY];
// With Next.js's own keys in it and without a URL, Next.js hands this on as it is.
const keepRows = (rows: number) => window.history.replaceState({ ...window.history.state, [ROWS_KEY]: rows }, '');

/** Where a page nobody sees was scrolled to. In the tab's storage: a page that is being left can't change its history entry. */
const Y_KEY = 'listY';
/** A browser that blocks it has none. */
const tabStorage = () => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};
/** The list's address, without the concert that is open beside it. */
const listUrl = (href: string) => {
  const url = new URL(href);
  url.searchParams.delete('concert');
  return url.href;
};

/**
 * How many of `total` rows are on the page (#12): the first ones, and more as the user comes
 * near the end of them, where `end` is. They only get more: with other filters, or when the
 * panel closes, the page stays where it is.
 *
 * The history entry remembers how many there were, so Back and a reload find the place again:
 * the browser can only scroll to what is there.
 */
export function useListRows(total: number): { rows: number; end: RefObject<HTMLDivElement | null> } {
  const [rows, setRows] = useState(LIST_STEP);
  const end = useRef<HTMLDivElement>(null);
  const goTo = useRef<number | null>(null);

  // Before the browser scrolls to where the page was: it does that right after Back's render.
  useLayoutEffect(() => {
    const kept = keptRows();
    const left = JSON.parse(tabStorage()?.getItem(Y_KEY) ?? 'null') as { url: string; y: number } | null;
    tabStorage()?.removeItem(Y_KEY);
    if (!kept) return;
    // After a full load it has tried already, on a page of LIST_STEP rows.
    const bottom = document.documentElement.scrollHeight - window.innerHeight;
    if (left && left.y > bottom) {
      const { href } = window.location;
      // Back from an open concert before the page works (#302): the list is where it was beside the concert.
      // Not if the browser stands above the bottom: it has found the place, and the list was scrolled later.
      const back = listUrl(left.url) === listUrl(href) && window.scrollY >= bottom - 1;
      if (left.url === href || back) goTo.current = left.y;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the history entry is the browser's, and the rows have to be there before it scrolls, after the render that matches the server's
    setRows(kept);
  }, []);
  useLayoutEffect(() => {
    if (goTo.current === null || rows === LIST_STEP) return;
    window.scrollTo(0, goTo.current);
    goTo.current = null;
  }, [rows]);

  // After every render: a link to this same page and router.refresh() clear the entry's state.
  useEffect(() => {
    if (rows > LIST_STEP && keptRows() !== rows) keepRows(rows);
  });

  // A page is hidden before it is left by a full load, and before the phone drops it in the
  // background. Seen again, it was neither, and the place would be an old one later on.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') tabStorage()?.setItem(Y_KEY, JSON.stringify({ url: window.location.href, y: window.scrollY }));
      else tabStorage()?.removeItem(Y_KEY);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // A new observer for each step: it says at once whether the end is still near.
  useEffect(() => {
    if (!end.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        // A busy phone hands over several at once: the last one tells how it is now.
        if (entries[entries.length - 1].isIntersecting) startTransition(() => setRows((n) => n + LIST_STEP));
      },
      { rootMargin: `${AHEAD_PX}px 0px` }
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [rows, total]);

  return { rows, end };
}
