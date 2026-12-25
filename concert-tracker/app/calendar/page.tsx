import { auth } from '@/auth';
import { getRelevantConcerts } from '@/lib/concerts';
import { serverToday } from '@/lib/concertDates';
import { getCountryNames } from '@/lib/storedCountryNames';
import { nearHomeText } from '@/lib/distance';
import { flightsFor } from '@/lib/flights/read';
import { toCalendarConcert } from '@/lib/pageConcert';
import SetupAgain from '@/app/components/SetupAgain';
import CalendarView from './CalendarView';

export const dynamic = 'force-dynamic';

export default async function CalendarPage() {
  const session = await auth();
  
  // Require authentication
  if (!session) {
    return (
      <div className="bg-gray-50 dark:bg-gray-900 p-8 h-page">
        <div className="h-full">
          <div className="text-center py-16">
            <h1 className="text-4xl font-bold mb-4">Please Log In</h1>
            <p className="text-gray-600 dark:text-gray-400">
              You need to be logged in to view your concert calendar.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const userId = parseInt(session.user.id);

  // Personalized read: global concerts filtered by the user's followed artists
  // and active countries (see lib/concerts.ts). No re-scan needed on pref change.
  const [{ concerts: concertsWithUserData, hasFavorites, home }, countryNames] = await Promise.all([getRelevantConcerts(userId), getCountryNames()]);
  const flights = await flightsFor(home.departures, concertsWithUserData);
  // Nothing ahead is no reason to hide what was: the past months have it.
  const anything = concertsWithUserData.length > 0 || (await getRelevantConcerts(userId, { upcomingOnly: false, take: 1 })).concerts.length > 0;

  return (
    <div className="bg-gray-50 dark:bg-gray-900 px-4 sm:px-8 py-4 lg:py-6 min-h-page lg:h-page lg:min-h-0">
      <div className="lg:h-full flex flex-col max-w-[1800px] mx-auto">
        <div className="mb-4 flex-shrink-0">
          <h1 className="text-4xl font-bold mb-1">Calendar</h1>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            View concerts by date with filters
          </p>
        </div>

        {!anything ? (
          <div className="text-center py-16 bg-white dark:bg-gray-800 rounded-lg shadow">
            <h2 className="text-2xl font-semibold mb-4">No matching concerts yet</h2>
            <p className="text-gray-600 dark:text-gray-400 mb-6">
              Follow some artists and pick your countries to see relevant concerts.
            </p>
            <SetupAgain step="artists" className="min-h-[44px] rounded-md bg-blue-700 px-6 py-3 text-white hover:bg-blue-800">Choose artists</SetupAgain>
          </div>
        ) : (
          <CalendarView
            initialConcerts={concertsWithUserData.map((c) => toCalendarConcert(c, home, flights.get(c.id)?.flight))}
            nearHome={nearHomeText(home)}
            hasFavorites={hasFavorites}
            countryNames={countryNames}
            serverToday={serverToday()}
          />
        )}
      </div>
    </div>
  );
}
