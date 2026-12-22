'use client';

import { useState } from 'react';

interface FavoritesByPlaysProps {
  artists: { id: number; playcount: number; favorite: boolean }[];
  setFavorite: (artistIds: number[], favorite: boolean) => Promise<boolean>;
}

/** Marks everyone the user has played often enough at once, so that dozens needn't be marked one by one (#15). */
export default function FavoritesByPlays({ artists, setFavorite }: FavoritesByPlaysProps) {
  const [plays, setPlays] = useState('500');
  /** The ones the last press marked: Undo takes the mark off exactly these. */
  const [marked, setMarked] = useState<number[] | null>(null);

  const least = Number(plays);
  const ids = least > 0 ? artists.filter((a) => !a.favorite && a.playcount >= least).map((a) => a.id) : [];
  const count = (n: number) => `${n} ${n === 1 ? 'artist' : 'artists'}`;

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (ids.length > 0 && (await setFavorite(ids, true))) setMarked(ids);
      }}
      className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm"
    >
      <label htmlFor="favorite-plays">Everyone with at least</label>
      <input
        id="favorite-plays"
        type="number"
        inputMode="numeric"
        min={1}
        value={plays}
        onChange={(e) => setPlays(e.target.value)}
        aria-describedby="favorite-plays-unit"
        className="w-24 rounded-lg border border-gray-300 bg-white px-3 py-1.5 dark:border-gray-600 dark:bg-gray-700"
      />
      <span id="favorite-plays-unit">all-time plays</span>
      <button
        type="submit"
        disabled={ids.length === 0}
        className="min-h-9 rounded-lg bg-blue-600 px-4 font-medium text-white hover:bg-blue-700 disabled:bg-gray-200 disabled:text-gray-600 dark:disabled:bg-gray-700 dark:disabled:text-gray-300"
      >
        Mark {count(ids.length)}
      </button>
      <span role="status">
        {marked && (
          <>
            {count(marked.length)} marked.{' '}
            <button
              type="button"
              onClick={async () => {
                if (await setFavorite(marked, false)) setMarked(null);
              }}
              className="font-medium text-blue-600 underline dark:text-blue-400"
            >
              Undo
            </button>
          </>
        )}
      </span>
    </form>
  );
}
