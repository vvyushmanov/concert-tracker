'use client';

import { useMemo, useSyncExternalStore } from 'react';
import type { ConcertStatus } from '@/lib/concertStatus';
import { onSaved, savedVersion, withSavedMarks } from '@/lib/savedMarks';

/** A page's concerts with the marks the user has saved since the page was rendered (#109). */
export function useSavedMarks<T extends { id: number; status: ConcertStatus }>(concerts: T[]): T[] {
  const version = useSyncExternalStore(onSaved, savedVersion, () => 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new version means new marks
  return useMemo(() => withSavedMarks(concerts), [concerts, version]);
}
