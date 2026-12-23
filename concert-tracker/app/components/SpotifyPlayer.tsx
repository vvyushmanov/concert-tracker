'use client';

/**
 * Listening on the page (#178), docs/SPOTIFY.md: Spotify's own player in a frame. It needs the
 * artist's exact ID (`Artist.spotifyId`) and no account: whoever is signed in to Spotify in this
 * browser hears whole songs, everybody else previews.
 */
import { useState } from 'react';
import { Play } from 'lucide-react';
import { normalizeText } from '@/lib/concertList';

export function SpotifyPlayer({ id, name }: { id: string; name: string }) {
  return (
    <iframe
      src={`https://open.spotify.com/embed/artist/${id}`}
      title={`${name} on Spotify`}
      height={152}
      loading="lazy"
      allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
      // Without it a dark page gives the frame's round corners a white ground
      style={{ colorScheme: 'normal' }}
      className="block w-full rounded-xl border-0"
    />
  );
}

export interface LineupArtist {
  artist: { name: string; followed?: boolean; spotifyId?: string | null };
}

/**
 * The performers of a concert, the user's own highlighted. One that can be listened to is a button:
 * the player opens under it. Nothing is loaded from Spotify before that, and one player at a time.
 */
export function Lineup({ names, artists }: { names: string[]; artists: LineupArtist[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const known = new Map(artists.map(({ artist }) => [normalizeText(artist.name), artist]));
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {names.map((name, i) => {
        const artist = known.get(normalizeText(name));
        const mine = !!artist?.followed;
        const look = `rounded-full px-2.5 py-1 text-sm ${mine ? 'bg-gray-900 text-white font-semibold dark:bg-gray-100 dark:text-gray-900' : 'bg-gray-100 dark:bg-gray-800'}`;
        const said = [mine && 'you follow', artist?.spotifyId && 'listen'].filter(Boolean).join(', ');
        const text = <>{name}{said && <span className="sr-only"> ({said})</span>}</>;
        if (!artist?.spotifyId) return <li key={`${name}-${i}`} className={look}>{text}</li>;
        return [
          <li key={`${name}-${i}`}>
            <button
              type="button"
              aria-expanded={open === i}
              onClick={() => setOpen(open === i ? null : i)}
              className={`${look} inline-flex items-center gap-1 text-left hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600`}
            >
              <Play aria-hidden="true" className="h-3.5 w-3.5 flex-none fill-current" />
              <span>{text}</span>
            </button>
          </li>,
          open === i && <li key="player" className="basis-full py-1"><SpotifyPlayer id={artist.spotifyId} name={name} /></li>,
        ];
      })}
    </ul>
  );
}
