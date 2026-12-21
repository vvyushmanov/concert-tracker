'use client';

import { useEffect, useState } from 'react';
import { viewerToday } from '@/lib/concertDates';

/**
 * The viewer's calendar day in the concert encoding (lib/concertDates.ts).
 *
 * The first render uses `serverToday`, so the server and the browser render
 * the same markup; after mount it switches to the viewer's own day. It moves
 * on at local midnight and re-checks when the tab becomes visible again, so a
 * page left open overnight doesn't keep yesterday's concerts as upcoming.
 */
export function useViewerToday(serverToday: number): number {
  const [today, setToday] = useState(serverToday);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      setToday(viewerToday());
      clearTimeout(timer);
      const now = new Date();
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = setTimeout(update, nextMidnight.getTime() - now.getTime() + 1000);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') update();
    };
    update();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return today;
}
