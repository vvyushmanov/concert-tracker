import Link from 'next/link';
import { auth } from '@/auth';
import { getRelevantConcerts } from '@/lib/concerts';
import ConcertGrid from './ConcertGrid';
import { followedArtistOptions } from '@/lib/concertList';
import { isUpcoming, serverToday } from '@/lib/concertDates';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const session = await auth();
  
  // Require authentication
  if (!session) {
    return (
      <div className="min-h-screen p-8 bg-gray-50 dark:bg-gray-900">
        <div className="max-w-7xl mx-auto">
          <div className="text-center py-16">
            <h1 className="text-3xl font-bold mb-4">Please Log In</h1>
            <p className="text-gray-600 dark:text-gray-400">
              You need to be logged in to view your concerts.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const userId = parseInt(session.user.id);

  // Personalized read: global concerts filtered by the user's followed artists
  // and active countries (see lib/concerts.ts). Reflects preference changes
  // instantly — no re-scan required.
  const { concerts: concertsWithUserData, followedArtistIds } = await getRelevantConcerts(userId);
  const today = serverToday();

  // Counts by the server's day: the list itself trims to the viewer's day.
  const upcoming = concertsWithUserData.filter((c) => isUpcoming(c, today));
  const stats = {
    total: upcoming.length,
    artists: followedArtistOptions(upcoming).length,
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <div className="p-4 sm:p-8">
        <div className="mb-6">
          <h1 className="text-3xl font-bold mb-2">Concerts</h1>
          <p className="text-gray-600 dark:text-gray-400">
            {stats.total} concerts from {stats.artists} of your artists
          </p>
        </div>

        {followedArtistIds.length === 0 ? (
          <div className="text-center py-16 bg-white dark:bg-gray-800 rounded-lg shadow">
            <h2 className="text-2xl font-semibold mb-4">No matching concerts yet</h2>
            <p className="text-gray-600 dark:text-gray-400 mb-6">
              Follow some artists (or sync your Last.fm) and pick your countries to see relevant concerts. 🎵
            </p>
            <Link
              href="/artists"
              className="inline-block px-6 py-3 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors"
            >
              Manage Artists
            </Link>
          </div>
        ) : (
          <ConcertGrid
            initialConcerts={concertsWithUserData}
            serverToday={today}
          />
        )}
      </div>
    </div>
  );
}
