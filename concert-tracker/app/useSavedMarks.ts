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

/**
 * The same for concerts that came in several lists, each at its own time: one list by date.
 * A concert that is in more than one of them is there once, as the first of them has it.
 */
export function useSavedMarksIn<T extends { id: number; dateStart: number; status: ConcertStatus }>(lists: T[][]): T[] {
  const version = useSyncExternalStore(onSaved, savedVersion, () => 0);
  return useMemo(() => {
    const byId = new Map<number, T>();
    for (const c of lists.flatMap((list) => withSavedMarks(list))) if (!byId.has(c.id)) byId.set(c.id, c);
    return Array.from(byId.values()).sort((a, b) => a.dateStart - b.dateStart || a.id - b.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new version means new marks
  }, [lists, version]);
}
