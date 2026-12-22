'use client';

import { Heart } from 'lucide-react';
import { useFavorites } from './useFavorites';

interface FavoriteButtonProps {
  name: string;
  on: boolean;
  onChange: (on: boolean) => void;
  /** With the word next to the heart. */
  labelled?: boolean;
}

/** A heart, not a star: the star is "Interested" on a concert. */
export default function FavoriteButton({ name, on, onChange, labelled = false }: FavoriteButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`Favorite: ${name}`}
      title={on ? 'No longer a favorite' : 'Mark as a favorite'}
      onClick={(e) => {
        // On a card, which is a link.
        e.preventDefault();
        e.stopPropagation();
        onChange(!on);
      }}
      className={`inline-flex items-center justify-center gap-1.5 border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
        labelled ? 'min-h-9 rounded-lg px-4 text-sm font-medium' : 'h-11 w-11 flex-none rounded-full'
      } ${
        on
          ? 'border-red-700 bg-red-50 text-red-700 hover:bg-red-100 dark:border-red-400 dark:bg-red-950 dark:text-red-400 dark:hover:bg-red-900'
          : 'border-gray-300 text-gray-700 hover:border-gray-500 dark:border-gray-600 dark:text-gray-300 dark:hover:border-gray-400'
      }`}
    >
      <Heart aria-hidden="true" className={`flex-none ${labelled ? 'h-4 w-4' : 'h-5 w-5'} ${on ? 'fill-current' : ''}`} />
      {labelled && 'Favorite'}
    </button>
  );
}

/** The same on the artist's own page. */
export function ArtistFavorite({ artist }: { artist: { id: number; name: string; favorite: boolean } }) {
  const { isFavorite, setFavorite, error } = useFavorites();
  return (
    <>
      <FavoriteButton labelled name={artist.name} on={isFavorite(artist)} onChange={(on) => setFavorite([artist.id], on)} />
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">Couldn&apos;t save. Try again.</p>}
    </>
  );
}
