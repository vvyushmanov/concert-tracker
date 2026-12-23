'use client';

import { useCallback, useEffect, useRef, useTransition } from 'react';
import { useRouter } from 'next/navigation';

/** Something was saved, and no page has been loaded since. */
let stale = false;
let said: Said | null = null;

/** What the next page of the trips tells the user. */
export interface Said {
  text: string;
  /** A deleted trip that can come back. */
  deleted?: number;
}
/** Before going to another page: something was saved here, and this is to be said there. */
export function carryOver(message: Said): void {
  stale = true;
  said = message;
}
export function takeSaid(): Said | null {
  const message = said;
  said = null;
  return message;
}

/**
 * Loads the page again after something was saved. With Back, Next.js shows pages as it remembers them, and
 * it forgets a refresh when the user goes on before that is done: then the next page of the trips does it.
 * Also when the user comes back to the tab: they may have changed the trip on another device.
 */
export function useRefresh() {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const refresh = useCallback(() => {
    stale = true;
    start(() => router.refresh());
  }, [router]);

  const was = useRef(false);
  useEffect(() => {
    if (was.current && !refreshing) stale = false;
    was.current = refreshing;
  }, [refreshing]);

  useEffect(() => {
    if (stale) refresh();
    const onShow = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [refresh]);

  return { refresh, refreshing };
}
