'use client';

import { useState } from 'react';
import { CalendarDays, Globe, MapPin } from 'lucide-react';
import { format } from 'date-fns';
import { concertDay, isSingleDay, isUpcoming } from '@/lib/concertDates';
import type { ConcertStatus } from '@/lib/concertStatus';
import { useViewerToday } from '@/lib/useViewerToday';
import { useSavedMarks } from '@/app/useSavedMarks';
import { StatusBadge } from '@/app/components/ConcertStatus';
import Link from 'next/link';
import Image from 'next/image';

type Concert = {
  id: number;
  eventName: string;
  imageUrl: string | null;
  dateStart: number;
  dateEnd: number;
  venue: string;
  cityMapping: {
    id: number;
    originalCity: string;
    latitude: string | null;
    longitude: string | null;
    cityNormalized: {
      normalizedCity: string;
      country: {
        id: number;
        name: string;
        code: string;
      };
    };
  };
  countryObj?: {
    id: number;
    name: string;
    code: string;
  } | null;
  status: ConcertStatus;
};

type ArtistConcertsProps = {
  concerts: Concert[];
  /** Today as the server sees it; the browser switches to the viewer's own day. */
  serverToday: number;
};

export default function ArtistConcerts({ concerts: initialConcerts, serverToday }: ArtistConcertsProps) {
  const [showPastEvents, setShowPastEvents] = useState(false);
  
  const today = useViewerToday(serverToday);
  const concerts = useSavedMarks(initialConcerts);
  
  // Split concerts into upcoming and past
  const upcomingConcerts = concerts.filter(c => isUpcoming(c, today));
  const pastConcerts = concerts.filter(c => !isUpcoming(c, today));
  
  // Group by country
  const groupByCountry = (concertList: Concert[]) => {
    return concertList.reduce((acc, concert) => {
      const countryName = concert.countryObj?.name ?? 'Unknown';
      if (!acc[countryName]) {
        acc[countryName] = [];
      }
      acc[countryName].push(concert);
      return acc;
    }, {} as Record<string, Concert[]>);
  };
  
  const upcomingByCountry = groupByCountry(upcomingConcerts);
  const pastByCountry = groupByCountry(pastConcerts);
  
  const renderConcertCard = (concert: Concert, isPast: boolean = false) => {
    const startDate = concertDay(concert.dateStart);
    const endDate = concertDay(concert.dateEnd);
    const isSameDay = isSingleDay(concert);
    
    return (
      <Link
        key={concert.id}
        href={`/concerts/${concert.id}`}
        className="bg-white dark:bg-gray-800 rounded-lg shadow-md overflow-hidden hover:shadow-lg transition-shadow block relative"
      >
        <StatusBadge status={concert.status} className="absolute top-2 right-2 z-10" />
        {concert.imageUrl && (
          <Image 
            src={concert.imageUrl} 
            alt={concert.eventName}
            width={400}
            height={160}
            className={`w-full h-40 object-cover ${isPast ? 'grayscale' : ''}`}
          />
        )}
        <div className="p-4">
          <h3 className="font-bold mb-2 line-clamp-2">
            {concert.eventName}
          </h3>
          <div className="text-sm text-gray-600 dark:text-gray-400 space-y-1">
            <p className="flex items-start gap-2">
              <CalendarDays aria-hidden="true" className="mt-0.5 h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
              <span>
                {format(startDate, 'MMM dd, yyyy')}
                {!isSameDay && ` - ${format(endDate, 'MMM dd, yyyy')}`}
              </span>
            </p>
            <p className="flex items-start gap-2">
              <MapPin aria-hidden="true" className="mt-0.5 h-4 w-4 flex-none text-gray-500 dark:text-gray-400" />
              <span>{concert.venue}, {concert.cityMapping?.originalCity || 'Unknown'}</span>
            </p>
          </div>
        </div>
      </Link>
    );
  };

  return (
    <div className="space-y-8">
      {/* Stats and Toggle */}
      <div className="flex items-center justify-between">
        <div className="text-sm text-gray-600 dark:text-gray-400">
          {upcomingConcerts.length} upcoming concert{upcomingConcerts.length !== 1 ? 's' : ''}
          {pastConcerts.length > 0 && ` • ${pastConcerts.length} past concert${pastConcerts.length !== 1 ? 's' : ''}`}
        </div>
        {pastConcerts.length > 0 && (
          <button
            onClick={() => setShowPastEvents(!showPastEvents)}
            className="text-sm px-4 py-2 bg-gray-200 dark:bg-gray-700 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600"
          >
            {showPastEvents ? 'Hide' : 'Show'} Past Events
          </button>
        )}
      </div>

      {/* Upcoming Concerts */}
      {Object.keys(upcomingByCountry).length > 0 && (
        <div className="space-y-8">
          <h2 className="text-2xl font-bold">Upcoming Concerts</h2>
          {Object.entries(upcomingByCountry).map(([country, countryConcerts]) => (
            <div key={country}>
              <h3 className="text-xl font-bold mb-4 flex items-center gap-2">
                <Globe aria-hidden="true" className="h-5 w-5 flex-none text-gray-500 dark:text-gray-400" />
                <span>{country}</span>
                <span className="text-sm font-normal text-gray-500 dark:text-gray-400">
                  ({countryConcerts.length} {countryConcerts.length === 1 ? 'concert' : 'concerts'})
                </span>
              </h3>
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {countryConcerts.map((concert) => renderConcertCard(concert, false))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Past Concerts */}
      {showPastEvents && Object.keys(pastByCountry).length > 0 && (
        <div className="space-y-8 opacity-75">
          <h2 className="text-2xl font-bold text-gray-500 dark:text-gray-400">Past Concerts</h2>
          {Object.entries(pastByCountry).map(([country, countryConcerts]) => (
            <div key={country}>
              <h3 className="text-xl font-bold mb-4 flex items-center gap-2 text-gray-500 dark:text-gray-400">
                <Globe aria-hidden="true" className="h-5 w-5 flex-none text-gray-500 dark:text-gray-400" />
                <span>{country}</span>
                <span className="text-sm font-normal">
                  ({countryConcerts.length} {countryConcerts.length === 1 ? 'concert' : 'concerts'})
                </span>
              </h3>
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {countryConcerts.map((concert) => renderConcertCard(concert, true))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* No concerts message */}
      {upcomingConcerts.length === 0 && pastConcerts.length === 0 && (
        <div className="text-center py-12 text-gray-500 dark:text-gray-400">
          No concerts found for this artist.
        </div>
      )}
    </div>
  );
}
