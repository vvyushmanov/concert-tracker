'use client';

import { useCallback, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

/**
 * The user's favorite artists on a page (#15): a mark shows at once, and stays through
 * whatever the page loads until the server has it. What the page then loaded is the truth again.
 */
export function useFavorites() {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [saving, setSaving] = useState(0);
  const [pressed, setPressed] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [error, setError] = useState(false);
  // One request at a time: two presses of one heart must not arrive the other way round.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const settled = saving === 0 && !refreshing;
  const isFavorite = (artist: { id: number; favorite: boolean }) =>
    (settled ? undefined : pressed.get(artist.id)) ?? artist.favorite;

  const setFavorite = useCallback(
    (artistIds: number[], favorite: boolean) => {
      setError(false);
      setSaving((n) => n + 1);
      setPressed((before) => new Map([...(settled ? [] : before), ...artistIds.map((id) => [id, favorite] as const)]));
      const saved = queue.current.then(async () => {
        const res = await fetch('/api/user-artists', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ artistIds, favorite }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      });
      queue.current = saved
        .catch((err) => {
          console.error('Failed to save favorites:', err);
          setError(true);
        })
        .then(() => {
          // Also after a failure: the page shows what the server has.
          startRefresh(() => router.refresh());
          setSaving((n) => n - 1);
        });
      return saved.then(() => true, () => false);
    },
    [router, settled]
  );

  return { isFavorite, setFavorite, error };
}
