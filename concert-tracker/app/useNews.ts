'use client';

import { useCallback, useEffect, useState } from 'react';
import { format, isSameDay } from 'date-fns';
import { useBrowserValue } from '@/lib/useBrowserValue';
import type { Visit } from '@/lib/visits';

const post = (url: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true });

/**
 * The latest render whose news were marked as seen. Outside the component: Back
 * from another page brings this one up again with the data it had before.
 */
let lastSeenAt = 0;

/**
 * The visit behind the "New" lens (#40): reports the page load, says since when
 * concerts count as new, and marks them all as seen. `whole`: the page shows the whole list;
 * a part of it (the concerts of a notification, #9) is no visit: the rest wasn't seen.
 */
export function useNews(visit: Visit, whole = true) {
  const [seenAt, setSeenAt] = useState(lastSeenAt);
  const [error, setError] = useState(false);
  /** In the viewer's time zone, so only in the browser. */
  const since = useBrowserValue(() => {
    if (visit.first) return null;
    const d = new Date(visit.seenUntil * 1000);
    return isSameDay(d, new Date()) ? `today at ${format(d, 'HH:mm')}` : format(d, 'd MMM');
  }, null);

  useEffect(() => {
    if (!whole) return;
    // Lost on a bad connection: the same concerts are new again next time.
    post('/api/visits', { loadedAt: visit.loadedAt }).catch(() => {});
  }, [visit.loadedAt, whole]);

  const markAllSeen = useCallback(async () => {
    setSeenAt(visit.loadedAt);
    setError(false);
    const ok = await post('/api/visits/seen', { until: visit.loadedAt }).then((r) => r.ok, () => false);
    if (!ok) {
      setSeenAt(lastSeenAt);
      setError(true);
    } else {
      lastSeenAt = visit.loadedAt;
    }
    return ok;
  }, [visit.loadedAt]);

  return { allSeen: seenAt >= visit.loadedAt, since, markAllSeen, error };
}
