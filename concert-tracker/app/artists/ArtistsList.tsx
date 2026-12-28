'use client';

import { useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { Globe, Headphones, Heart, Music, Search, Volume2, X } from 'lucide-react';
import { Busy, Spinner } from '@/app/components/Waiting';
import FavoriteButton from './FavoriteButton';
import FavoritesByPlays from './FavoritesByPlays';
import { useFavorites } from './useFavorites';
import HistoryOffer from './HistoryOffer';

type Artist = {
  id: number;
  name: string;
  imageUrl: string | null;
  playcount: number;
  playcount12month: number;
  recent: boolean;
  favorite: boolean;
  upcomingConcertCount: number;
  countryCount: number;
  countries: string[];
  /** Their concerts are looked for now, or over the next days (#350). */
  search: 'now' | 'later' | null;
};

/** Which of the followed artists: those with upcoming concerts, the favorites (#15), or all. */
type Show = 'concerts' | 'favorites' | 'all';

type ArtistsListProps = {
  /** They use Spotify and haven't loaded their history file. */
  offerHistory?: boolean;
  artists: Artist[];
  /** What the page opens with. */
  show?: Show;
};

export default function ArtistsList({ artists: loaded, show: opensWith = 'concerts', offerHistory = false }: ArtistsListProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'name' | 'playcount' | 'playcount12month' | 'concerts'>('playcount12month');
  const [show, setShow] = useState<Show>(opensWith);
  /** Whose mark came off in this view of the favorites: they stay in it, so that nothing jumps under the finger. */
  const [justRemoved, setJustRemoved] = useState<number[]>([]);
  const [unfollowingId, setUnfollowingId] = useState<number | null>(null);
  /** Whose unfollow was not saved. */
  const [failedId, setFailedId] = useState<number | null>(null);
  const router = useRouter();

  const { isFavorite, setFavorite, error: favoriteError } = useFavorites();
  const artists = loaded.map((a) => ({ ...a, favorite: isFavorite(a) }));
  const shows: Record<Show, (a: Artist) => boolean> = {
    concerts: (a) => a.upcomingConcertCount > 0,
    favorites: (a) => a.favorite,
    all: () => true,
  };
  const counts = {
    concerts: artists.filter(shows.concerts).length,
    favorites: artists.filter(shows.favorites).length,
    all: artists.length,
  };
  const switches: [Show, string][] = [['concerts', 'With concerts'], ['favorites', 'Favorites'], ['all', 'All followed']];

  const handleUnfollow = async (e: React.MouseEvent, artistId: number) => {
    e.preventDefault();
    e.stopPropagation();
    setUnfollowingId(artistId);
    setFailedId(null);
    const r = await fetch(`/api/user-artists?artistId=${artistId}`, { method: 'DELETE' }).catch(() => null);
    setUnfollowingId(null);
    if (r?.ok) router.refresh();
    else setFailedId(artistId);
  };

  const mark = (id: number, on: boolean) => {
    if (!on) setJustRemoved((ids) => [...ids, id]);
    setFavorite([id], on);
  };

  // Filter and sort artists
  const inView = artists.filter((a) => shows[show](a) || (show === 'favorites' && justRemoved.includes(a.id)));
  const filteredArtists = inView
    .filter((a) => a.name.toLowerCase().includes(searchQuery.toLowerCase()))
    .sort((a, b) => {
      switch (sortBy) {
        case 'name':
          return a.name.localeCompare(b.name);
        case 'playcount':
          return b.playcount - a.playcount;
        case 'playcount12month':
          return b.playcount12month - a.playcount12month;
        case 'concerts':
          return b.upcomingConcertCount - a.upcomingConcertCount;
        default:
          return 0;
      }
    });

  return (
    <div className="space-y-6">
      {/* Search and Sort Panel */}
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
          <div className="md:col-span-2">
            <label htmlFor="filter-search-artists" className="block text-sm font-medium mb-2">Search Artists</label>
            <input
              id="filter-search-artists"
              type="text"
              placeholder="Search by artist name..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>

          <div>
            <label htmlFor="filter-sort-by" className="block text-sm font-medium mb-2">Sort By</label>
            <select
              id="filter-sort-by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700"
            >
              <option value="playcount12month">12-Month Plays</option>
              <option value="playcount">All-Time Plays</option>
              <option value="concerts">Upcoming Concerts</option>
              <option value="name">Artist Name</option>
            </select>
          </div>
        </div>

        <div role="group" aria-label="Which artists" className="mt-4 flex w-fit rounded-lg border border-gray-300 dark:border-gray-600 overflow-hidden text-sm">
          {switches.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={show === key}
              onClick={() => {
                setShow(key);
                setJustRemoved([]);
              }}
              className={`px-2.5 sm:px-4 py-2 transition-colors ${show === key ? 'bg-blue-600 text-white' : 'bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-300'}`}
            >
              {label} ({counts[key]})
            </button>
          ))}
        </div>

        {show === 'favorites' && (
          <div className="mt-4 space-y-3">
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Mark an artist with <Heart role="img" aria-label="the heart" className="inline h-4 w-4 align-text-bottom" />, then press
              “Favorite artists” in the filters of Concerts, Calendar or Map to see only their shows.
            </p>
            {artists.some((a) => a.playcount > 0) && <FavoritesByPlays artists={artists} setFavorite={setFavorite} />}
          </div>
        )}
        {favoriteError && <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">Couldn&apos;t save your favorites. Try again.</p>}

        {offerHistory && <HistoryOffer />}

        {/* Stats Row */}
        <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between">
          <div className="text-sm text-gray-600 dark:text-gray-400">
            Showing <span className="font-semibold text-gray-900 dark:text-gray-100">{filteredArtists.length}</span> of{' '}
            <span className="font-semibold text-gray-900 dark:text-gray-100">{inView.length}</span> artists
          </div>
          {searchQuery && (
            <button onClick={() => setSearchQuery('')} className="text-sm text-blue-600 dark:text-blue-400 hover:underline">
              Clear search
            </button>
          )}
        </div>
      </div>

      {/* Artists Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredArtists.length === 0 ? (
          <div className="col-span-full text-center py-12 text-gray-500 dark:text-gray-400">
            {show === 'favorites' && inView.length === 0 ? (
              'No favorites yet.'
            ) : show === 'concerts' && counts.concerts === 0 ? (
              <>{artists.some((a) => a.search) ? 'No upcoming concerts yet.' : 'None of your followed artists have upcoming concerts.'} Switch to <button onClick={() => setShow('all')} className="text-blue-600 dark:text-blue-400 hover:underline">All followed</button> to manage them.</>
            ) : (
              'No artists found matching your search.'
            )}
          </div>
        ) : (
          filteredArtists.map((artist) => (
            <Link
              key={artist.id}
              href={`/artists/${artist.id}`}
              className="relative bg-white dark:bg-gray-800 rounded-lg shadow-md overflow-hidden hover:shadow-lg transition-shadow"
            >
              <button
                onClick={(e) => handleUnfollow(e, artist.id)}
                disabled={unfollowingId === artist.id}
                title="Unfollow this artist"
                className="absolute top-2 right-2 z-10 px-3 py-1 rounded-full text-xs font-medium bg-white/95 dark:bg-gray-900/90 text-red-600 dark:text-red-400 border border-red-300 dark:border-red-700 shadow-sm hover:bg-red-600 hover:text-white hover:border-red-600 transition-colors disabled:opacity-50"
              >
                <span className="inline-flex items-center gap-1">
                  {unfollowingId === artist.id ? <Spinner className="h-3.5 w-3.5" /> : <X aria-hidden="true" className="h-3.5 w-3.5 flex-none" />}
                  Unfollow
                </span>
              </button>

              {artist.imageUrl && (
                <div className="w-full h-48 bg-gray-200 dark:bg-gray-700 relative">
                  <Image
                    src={artist.imageUrl}
                    alt={artist.name}
                    fill
                    className="object-cover"
                    sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
                  />
                </div>
              )}

              <div className="p-6">
                {/* The heart on the left, away from Unfollow: that one takes the mark with it */}
                <div className={`-ml-2 mb-3 flex items-center gap-2 ${artist.imageUrl ? '' : 'pr-20'}`}>
                  <FavoriteButton name={artist.name} on={artist.favorite} onChange={(on) => mark(artist.id, on)} />
                  <h2 className="min-w-0 break-words text-xl font-bold">{artist.name}</h2>
                </div>
                {failedId === artist.id && <p role="alert" className="mb-3 text-sm text-red-700 dark:text-red-400">That didn&apos;t work. Try again.</p>}

                <div className="space-y-2 text-sm text-gray-600 dark:text-gray-400">
                  <div className="flex items-center gap-2">
                    <Headphones aria-hidden="true" className="h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
                    <span>{artist.playcount12month.toLocaleString()} plays (12 months)</span>
                    {artist.recent && (
                      <span className="text-xs bg-green-100 dark:bg-green-900 text-green-700 dark:text-green-300 px-2 py-0.5 rounded-full">Recent</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Volume2 aria-hidden="true" className="h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
                    <span>{artist.playcount.toLocaleString()} all-time plays</span>
                  </div>
                  {artist.upcomingConcertCount > 0 ? (
                    <>
                      <div className="flex items-center gap-2">
                        <Music aria-hidden="true" className="h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
                        <span>{artist.upcomingConcertCount} upcoming {artist.upcomingConcertCount === 1 ? 'concert' : 'concerts'}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Globe aria-hidden="true" className="h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
                        <span>{artist.countryCount} {artist.countryCount === 1 ? 'country' : 'countries'}</span>
                      </div>
                    </>
                  ) : artist.search ? null : (
                    <div className="flex items-center gap-2 text-gray-400 dark:text-gray-500">
                      <Music aria-hidden="true" className="h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
                      <span>No upcoming concerts in your countries</span>
                    </div>
                  )}
                  {artist.search && (
                    <div className="flex items-center gap-2">
                      {artist.search === 'now' ? <Busy>Looking for concerts…</Busy> : (
                        <>
                          <Search aria-hidden="true" className="h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
                          <span>Looked for over the next days</span>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {artist.countries.length > 0 && (
                  <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700">
                    <div className="flex flex-wrap gap-2">
                      {artist.countries.slice(0, 5).map((country) => (
                        <span key={country} className="text-xs bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 px-2 py-1 rounded">
                          {country}
                        </span>
                      ))}
                      {artist.countries.length > 5 && (
                        <span className="text-xs text-gray-500 dark:text-gray-400">+{artist.countries.length - 5} more</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </Link>
          ))
        )}
      </div>
    </div>
  );
}
