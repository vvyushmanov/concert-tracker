import { auth } from '@/auth';
import { getRelevantConcerts } from '@/lib/concerts';
import { toCountryConcert } from '@/lib/pageConcert';
import { serverToday } from '@/lib/concertDates';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Globe, MapPin, MicVocal, Music } from 'lucide-react';
import CountryConcerts from './CountryConcerts';

export const dynamic = 'force-dynamic';

export default async function CountryDetailPage({ params }: { params: Promise<{ country: string }> }) {
  const { country: countryParam } = await params;
  const country = decodeURIComponent(countryParam);
  
  const session = await auth();
  if (!session) {
    notFound();
  }
  const userId = parseInt(session.user.id);

  // Personalized read: this country's upcoming concerts relevant to the user
  // (followed artists in active countries), via the shared helper.
  const { concerts: transformedConcerts } = await getRelevantConcerts(userId, { countryName: country });

  if (transformedConcerts.length === 0) {
    notFound();
  }

  // Get unique normalized cities and artists
  const cities = [...new Set(transformedConcerts
    .map((c: any) => c.cityMapping?.cityNormalized?.normalizedCity)
    .filter((city: any): city is string => typeof city === 'string')
  )];
  const artists = new Set(
    transformedConcerts.map((c: any) => c.artist?.name).filter(Boolean)
  ).size;

  return (
    <div className="min-h-page py-6 sm:py-8 bg-gray-50 dark:bg-gray-900">
      <div className="page-column">
        {/* Back button */}
        <Link 
          href="/countries"
          className="inline-flex items-center gap-1.5 text-blue-600 dark:text-blue-400 hover:underline mb-6"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />
          Back to Countries
        </Link>

        {/* Country header */}
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-8 mb-6">
          <h1 className="text-4xl font-bold mb-4 flex items-center gap-3">
            <Globe aria-hidden="true" className="h-7 w-7 flex-none text-gray-500 dark:text-gray-400" />
            <span>{country}</span>
          </h1>
          
          <div className="flex flex-wrap gap-6 text-gray-600 dark:text-gray-400">
            <div className="flex items-center gap-2">
              <Music aria-hidden="true" className="h-5 w-5 flex-none text-gray-500 dark:text-gray-400" />
              <span>{transformedConcerts.length} {transformedConcerts.length === 1 ? 'concert' : 'concerts'}</span>
            </div>
            <div className="flex items-center gap-2">
              <MapPin aria-hidden="true" className="h-5 w-5 flex-none text-gray-500 dark:text-gray-400" />
              <span>{cities.length} {cities.length === 1 ? 'city' : 'cities'}</span>
            </div>
            <div className="flex items-center gap-2">
              <MicVocal aria-hidden="true" className="h-5 w-5 flex-none text-gray-500 dark:text-gray-400" />
              <span>{artists} artists</span>
            </div>
          </div>
        </div>

        {/* Concerts */}
        <CountryConcerts concerts={transformedConcerts.map(toCountryConcert)} serverToday={serverToday()} />
      </div>
    </div>
  );
}
