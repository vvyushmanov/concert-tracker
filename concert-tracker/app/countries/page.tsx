import { auth } from '@/auth';
import { getRelevantConcerts } from '@/lib/concerts';
import { serverToday } from '@/lib/concertDates';
import Link from 'next/link';
import { Globe, MapPin, MicVocal, Music } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function CountriesPage() {
  const session = await auth();
  
  // Require authentication
  if (!session) {
    return (
      <div className="min-h-page py-6 sm:py-8 bg-gray-50 dark:bg-gray-900">
        <div className="page-column">
          <div className="text-center py-16">
            <h1 className="text-4xl font-bold mb-4">Please Log In</h1>
            <p className="text-gray-600 dark:text-gray-400">
              You need to be logged in to view your countries.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const userId = parseInt(session.user.id);

  // Personalized read: global concerts filtered by the user's followed artists
  // and active countries (see lib/concerts.ts).
  const { concerts } = await getRelevantConcerts(userId, { upcomingFrom: serverToday() });

  // Group concerts by country
  type CountryAgg = { count: number; cities: Set<string>; artists: Set<string> };
  const concertsByCountry = concerts.reduce((acc: Record<string, CountryAgg>, concert: any) => {
    const countryName = concert.countryObj?.name;
    if (!acc[countryName]) {
      acc[countryName] = {
        count: 0,
        cities: new Set<string>(),
        artists: new Set<string>(),
      };
    }
    acc[countryName].count++;
    acc[countryName].cities.add(concert.cityMapping.cityNormalized.normalizedCity);
    if (concert.artist?.name) {
      acc[countryName].artists.add(concert.artist.name);
    }
    return acc;
  }, {} as Record<string, { count: number; cities: Set<string>; artists: Set<string> }>);

  // Convert to array and sort by concert count
  const countriesData = Object.entries(concertsByCountry)
    .map(([country, data]) => ({
      country,
      concertCount: data.count,
      cityCount: data.cities.size,
      artistCount: data.artists.size,
      cities: Array.from(data.cities).slice(0, 5),
    }))
    .sort((a, b) => b.concertCount - a.concertCount);

  return (
    <div className="min-h-page py-6 sm:py-8 bg-gray-50 dark:bg-gray-900">
      <div className="page-column">
        <div className="mb-6">
          <h1 className="text-4xl font-bold mb-2">Countries</h1>
          <p className="text-gray-600 dark:text-gray-400">
            Concerts across {countriesData.length} {countriesData.length === 1 ? 'country' : 'countries'}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {countriesData.map((countryData) => (
            <Link
              key={countryData.country}
              href={`/countries/${encodeURIComponent(countryData.country)}`}
              className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6 hover:shadow-lg transition-shadow"
            >
              <h2 className="text-2xl font-bold mb-4 flex items-center gap-2">
                <Globe aria-hidden="true" className="h-6 w-6 flex-none text-gray-500 dark:text-gray-400" />
                <span>{countryData.country}</span>
              </h2>
              
              <div className="space-y-3 text-sm text-gray-600 dark:text-gray-400">
                <div className="flex items-center gap-2">
                  <Music aria-hidden="true" className="h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
                  <span>
                    <strong className="text-gray-900 dark:text-white">
                      {countryData.concertCount}
                    </strong>{' '}
                    {countryData.concertCount === 1 ? 'concert' : 'concerts'}
                  </span>
                </div>
                
                <div className="flex items-center gap-2">
                  <MicVocal aria-hidden="true" className="h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
                  <span>
                    <strong className="text-gray-900 dark:text-white">
                      {countryData.artistCount}
                    </strong>{' '}
                    {countryData.artistCount === 1 ? 'artist' : 'artists'}
                  </span>
                </div>
                
                <div className="flex items-center gap-2">
                  <MapPin aria-hidden="true" className="h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
                  <span>
                    <strong className="text-gray-900 dark:text-white">
                      {countryData.cityCount}
                    </strong>{' '}
                    {countryData.cityCount === 1 ? 'city' : 'cities'}
                  </span>
                </div>
              </div>

              {countryData.cities.length > 0 && (
                <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">Top cities:</p>
                  <div className="flex flex-wrap gap-2">
                    {countryData.cities.map((city) => (
                      <span
                        key={city}
                        className="text-xs bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 px-2 py-1 rounded"
                      >
                        {city}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
