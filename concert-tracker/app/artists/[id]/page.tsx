import { prisma } from '@/lib/prisma';
import { auth } from '@/auth';
import LookingForConcerts from '@/app/components/LookingForConcerts';
import { lookingForSafely } from '@/lib/concertSearch/soon';
import { getRelevantConcerts } from '@/lib/concerts';
import { toCardConcert } from '@/lib/pageConcert';
import { withPlays } from '@/lib/plays';
import { serverToday } from '@/lib/concertDates';
import { onlyOf } from '@/lib/lookingText';
import Link from 'next/link';
import Image from 'next/image';
import { notFound } from 'next/navigation';
import { ArrowLeft, ExternalLink, Globe, Headphones, Music, Volume2 } from 'lucide-react';
import ArtistConcerts from './ArtistConcerts';
import FollowButton from './FollowButton';
import NewImageButton from './NewImageButton';
import { ArtistFavorite } from '../FavoriteButton';
import { SpotifyPlayer } from '@/app/components/SpotifyPlayer';

export const dynamic = 'force-dynamic';

export default async function ArtistDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  const { id } = await params;
  const artistId = parseInt(id);
  
  if (isNaN(artistId)) {
    notFound();
  }

  // Require authentication
  if (!session) {
    return (
      <div className="min-h-page py-6 sm:py-8 bg-gray-50 dark:bg-gray-900">
        <div className="page-column">
          <div className="text-center py-16">
            <h1 className="text-3xl font-bold mb-4">Please Log In</h1>
            <p className="text-gray-600 dark:text-gray-400">
              You need to be logged in to view artist details.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const userId = parseInt(session.user.id);

  const artist = await prisma.artist.findUnique({
    where: { id: artistId },
  });

  if (!artist) {
    notFound();
  }

  // This artist's upcoming concerts in the user's countries, followed or not: a line-up leads here
  // from any concert. The /artists list has followed ones only, and counts the same for them.
  const search = onlyOf(await lookingForSafely(userId), artistId);
  const { concerts, followedArtistIds } = await getRelevantConcerts(userId, { withArtist: artistId });
  const isFollowing = followedArtistIds.includes(artistId);

  // Get user-specific artist stats
  const follow = await prisma.userArtist.findUnique({
    where: {
      userId_artistId: { userId, artistId }
    }
  });
  const userArtistStats = follow && withPlays(follow);

  // Get unique countries
  const countries = [...new Set(concerts.map(c => c.countryObj?.name || 'Unknown'))];

  return (
    <div className="min-h-page py-6 sm:py-8 bg-gray-50 dark:bg-gray-900">
      <div className="page-column">
        {/* Back button */}
        <Link 
          href="/artists"
          className="inline-flex items-center gap-1.5 text-blue-600 dark:text-blue-400 hover:underline mb-6"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />
          Back to Artists
        </Link>

        {/* Artist header */}
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-5 sm:p-8 mb-6">
          <div className="flex flex-wrap gap-6">
            {/* Artist Image */}
            {artist.imageUrl && (
              <div className="flex-shrink-0">
                <div className="w-48 h-48 relative rounded-lg overflow-hidden">
                  <Image
                    src={artist.imageUrl}
                    alt={artist.name}
                    fill
                    className="object-cover"
                    sizes="192px"
                  />
                </div>
              </div>
            )}
            
            {/* Artist Info */}
            <div className="min-w-0 flex-1 basis-60">
              <div className="flex flex-wrap items-start justify-between mb-4 gap-x-4 gap-y-2">
                <h1 className="text-4xl font-bold">{artist.name}</h1>
                <div className="flex flex-wrap items-center gap-3">
                  {userArtistStats?.recent && (
                    <span className="text-sm bg-green-100 dark:bg-green-900 text-green-700 dark:text-green-300 px-3 py-1 rounded-full">
                      Recently Played
                    </span>
                  )}
                  {userArtistStats && (
                    <ArtistFavorite artist={{ id: artistId, name: artist.name, favorite: userArtistStats.favorite }} />
                  )}
                  <FollowButton artistId={artistId} initialFollowing={isFollowing} />
                </div>
              </div>
              
              <div className="flex flex-wrap gap-6 text-gray-600 dark:text-gray-400">
                <div className="flex items-center gap-2">
                  <Headphones aria-hidden="true" className="h-5 w-5 flex-none text-gray-500 dark:text-gray-400" />
                  <span>{(userArtistStats?.playcount12month || 0).toLocaleString()} plays (12 months)</span>
                </div>
                <div className="flex items-center gap-2">
                  <Volume2 aria-hidden="true" className="h-5 w-5 flex-none text-gray-500 dark:text-gray-400" />
                  <span>{(userArtistStats?.playcount || 0).toLocaleString()} all-time plays</span>
                </div>
                <div className="flex items-center gap-2">
                  <Music aria-hidden="true" className="h-5 w-5 flex-none text-gray-500 dark:text-gray-400" />
                  <span>{concerts.length} {concerts.length === 1 ? 'concert' : 'concerts'}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Globe aria-hidden="true" className="h-5 w-5 flex-none text-gray-500 dark:text-gray-400" />
                  <span>{countries.length} {countries.length === 1 ? 'country' : 'countries'}</span>
                </div>
              </div>
              
              {/* The artist elsewhere */}
              <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t border-gray-200 pt-4 dark:border-gray-700">
                <a
                  href={`https://www.last.fm/music/${encodeURIComponent(artist.name)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 text-blue-600 dark:text-blue-400 hover:underline"
                >
                  <Image
                    src="https://cdn.last.fm/favicon.ico"
                    alt="Last.fm"
                    width={16}
                    height={16}
                    className="flex-shrink-0"
                  />
                  <span>View on Last.fm</span>
                </a>
                <a
                  href={artist.spotifyId ? `https://open.spotify.com/artist/${artist.spotifyId}` : `https://open.spotify.com/search/${encodeURIComponent(artist.name)}/artists`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 text-blue-600 dark:text-blue-400 hover:underline"
                >
                  <ExternalLink aria-hidden="true" className="h-4 w-4 flex-none" />
                  <span>{artist.spotifyId ? 'Open in Spotify' : 'Search on Spotify'}</span>
                </a>
                {session.user.role === 'ADMIN' && <NewImageButton artistId={artistId} hasImage={!!artist.imageUrl} />}
              </div>
            </div>
          </div>
        </div>

        {artist.spotifyId && (
          <section aria-label="Listen" className="mb-6">
            <SpotifyPlayer id={artist.spotifyId} name={artist.name} />
          </section>
        )}

        {/* Concerts */}
        <LookingForConcerts search={search} artistId={artistId} className="mb-6" />
        <ArtistConcerts concerts={concerts.map(toCardConcert)} serverToday={serverToday()} isLookedFor={search !== null} />
      </div>
    </div>
  );
}
