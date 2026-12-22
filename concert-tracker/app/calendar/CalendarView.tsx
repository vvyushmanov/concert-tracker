'use client';

import { useState, useEffect, useRef } from 'react';
import { ArrowLeft, ArrowRight, ExternalLink, ListFilter, MapPin } from 'lucide-react';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, startOfWeek, endOfWeek, addMonths, subMonths, isToday, isBefore, startOfDay } from 'date-fns';
import { concertDay, concertDayKey, isUpcoming } from '@/lib/concertDates';
import { isSaved, STATUS_LABEL, strongestStatus, type ConcertStatus } from '@/lib/concertStatus';
import { useViewerToday } from '@/lib/useViewerToday';
import { useSavedMarks } from '@/app/useSavedMarks';
import { StatusBadge, StatusIcon } from '@/app/components/ConcertStatus';
import Sheet, { FilterSheetButtons, SheetButton } from '@/app/components/Sheet';
import Link from 'next/link';

type Concert = {
  id: number;
  eventName: string;
  eventUrl: string;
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
  artistId: number;
  artist: {
    id: number;
    name: string;
  };
  artists?: {
    artistId: number;
    artist: { id: number; name: string; followed?: boolean };
  }[];
};

type CalendarViewProps = {
  initialConcerts: Concert[];
  artists: { id: number; name: string }[];
  countries: string[];
  cities: { city: string; country: string }[];
  /** Today as the server sees it; the browser switches to the viewer's own day. */
  serverToday: number;
};

/** What a day's button says to a screen reader after the number: on a phone the day shows only its marks. */
const dayDetails = (day: Date, concerts: Concert[]) =>
  concerts.length === 0
    ? format(day, 'MMMM')
    : `${format(day, 'MMMM')}: ${concerts.length} ${concerts.length === 1 ? 'concert' : 'concerts'}, ${concerts
        .map((c) => (isSaved(c.status) ? `${c.artist.name} (${STATUS_LABEL[c.status].toLowerCase()})` : c.artist.name))
        .join(', ')}`;

export default function CalendarView({ initialConcerts, artists, countries, cities, serverToday }: CalendarViewProps) {
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [selectedArtist, setSelectedArtist] = useState<number | null>(null);
  const [selectedCountry, setSelectedCountry] = useState<string | null>(null);
  const [selectedCity, setSelectedCity] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  const [showSavedOnly, setShowSavedOnly] = useState(false);
  const [showPastEvents, setShowPastEvents] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersButtonRef = useRef<HTMLButtonElement>(null);

  const today = useViewerToday(serverToday);
  const concerts = useSavedMarks(initialConcerts);

  // Filter cities based on selected country
  const availableCities = selectedCountry
    ? cities.filter(c => c.country === selectedCountry).map(c => c.city)
    : cities.map(c => c.city);

  // Remove duplicates and sort
  const uniqueCities = Array.from(new Set(availableCities)).sort();

  // Reset city selection if it's not in available cities when country changes
  useEffect(() => {
    if (selectedCity && !uniqueCities.includes(selectedCity)) {
      setSelectedCity(null);
    }
  }, [selectedCountry, selectedCity, uniqueCities]);

  // Filter concerts
  const filteredConcerts = concerts.filter(concert => {
    // Artist filter - check if artist performs at this concert (any role)
    if (selectedArtist && concert.artists && !concert.artists.some((ac: any) => ac.artistId === selectedArtist)) return false;
    // Country filter
    if (selectedCountry && concert.countryObj?.name !== selectedCountry) return false;
    if (selectedCity && concert.cityMapping?.cityNormalized?.normalizedCity !== selectedCity) return false;
    if (showSavedOnly && !isSaved(concert.status)) return false;
    return true;
  });

  // Calendar calculations
  const monthStart = startOfMonth(currentMonth);
  const monthEnd = endOfMonth(currentMonth);
  const calendarStart = startOfWeek(monthStart);
  const calendarEnd = endOfWeek(monthEnd);
  const days = eachDayOfInterval({ start: calendarStart, end: calendarEnd });

  // Group concerts by date
  const concertsByDate = filteredConcerts.reduce((acc, concert) => {
    const dateKey = concertDayKey(concert.dateStart);
    if (!acc[dateKey]) {
      acc[dateKey] = [];
    }
    acc[dateKey].push(concert);
    return acc;
  }, {} as Record<string, Concert[]>);

  // Get concerts for selected day
  const selectedDayConcerts = selectedDay 
    ? concertsByDate[format(selectedDay, 'yyyy-MM-dd')] || []
    : [];

  // Split into upcoming and past
  const upcomingConcerts = filteredConcerts.filter(c => isUpcoming(c, today));
  const pastConcerts = filteredConcerts.filter(c => !isUpcoming(c, today));

  const filterCount = [selectedArtist, selectedCountry, selectedCity, showSavedOnly].filter(Boolean).length;
  const clearFilters = () => {
    setSelectedArtist(null);
    setSelectedCountry(null);
    setSelectedCity(null);
    setShowSavedOnly(false);
  };

  return (
    <div className="flex flex-col lg:flex-row gap-4 flex-1 lg:overflow-hidden">
      {/* Filters: a column on the left, below 1024 px a bottom sheet */}
      <Sheet
        title="Filters"
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        below="lg"
        openerRef={filtersButtonRef}
        className="lg:w-64 lg:flex-none lg:overflow-y-auto lg:rounded-lg lg:bg-white lg:p-4 lg:shadow-md lg:dark:bg-gray-800"
        footer={
          <FilterSheetButtons onReset={clearFilters} onShow={() => setFiltersOpen(false)}>
            Show {upcomingConcerts.length} {upcomingConcerts.length === 1 ? 'concert' : 'concerts'}
          </FilterSheetButtons>
        }
      >
        <h2 className="max-lg:hidden text-lg font-bold mb-4">Filters</h2>
        
        <div className="space-y-4">
          <div>
            <label htmlFor="filter-artist" className="block text-sm font-medium mb-2">Artist</label>
            <select
              id="filter-artist"
              value={selectedArtist || ''}
              onChange={(e) => setSelectedArtist(e.target.value ? parseInt(e.target.value) : null)}
              className="w-full px-2 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700"
            >
              <option value="">All Artists</option>
              {artists.map(artist => (
                <option key={artist.id} value={artist.id}>{artist.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-country" className="block text-sm font-medium mb-2">Country</label>
            <select
              id="filter-country"
              value={selectedCountry || ''}
              onChange={(e) => setSelectedCountry(e.target.value || null)}
              className="w-full px-2 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700"
            >
              <option value="">All Countries</option>
              {countries.map(country => (
                <option key={country} value={country}>{country}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-city" className="block text-sm font-medium mb-2">City</label>
            <select
              id="filter-city"
              value={selectedCity || ''}
              onChange={(e) => setSelectedCity(e.target.value || null)}
              className="w-full px-2 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700"
              disabled={uniqueCities.length === 0}
            >
              <option value="">{selectedCountry ? 'All Cities' : 'Select Country First'}</option>
              {uniqueCities.map(city => (
                <option key={city} value={city}>{city}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={showSavedOnly}
                onChange={(e) => setShowSavedOnly(e.target.checked)}
                className="w-4 h-4"
              />
              <span className="text-sm font-medium">Saved only (interested or going)</span>
            </label>
          </div>

          <button
            onClick={clearFilters}
            className="max-lg:hidden w-full px-3 py-2 text-sm bg-gray-200 dark:bg-gray-700 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600"
          >
            Clear Filters
          </button>
        </div>
      </Sheet>

      {/* Main Content - Two Column Layout */}
      <div className="grid grid-cols-1 content-start max-xl:auto-rows-max xl:content-stretch xl:grid-cols-[minmax(600px,1fr),420px] gap-4 flex-1 lg:overflow-y-auto xl:overflow-hidden">
        {/* Left Column - Calendar */}
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-3 sm:p-5 flex flex-col overflow-hidden">
          <div className="flex items-center gap-1.5 lg:justify-between mb-3 lg:mb-4 flex-shrink-0">
            <button
              onClick={() => setCurrentMonth(subMonths(currentMonth, 1))}
              aria-label="Previous month"
              className="inline-flex items-center justify-center gap-1.5 max-lg:h-11 max-lg:w-11 lg:px-3 lg:py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
            >
              <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />
              <span className="max-lg:hidden">Previous</span>
            </button>
            
            {/* As wide for every month: the arrows stay under the finger */}
            <h2 className="text-lg font-bold max-lg:w-36 max-sm:w-24 max-lg:text-center" aria-live="polite">
              <span className="sm:hidden">{format(currentMonth, 'MMM yyyy')}</span>
              <span className="max-sm:hidden">{format(currentMonth, 'MMMM yyyy')}</span>
            </h2>
            
            <button
              onClick={() => setCurrentMonth(addMonths(currentMonth, 1))}
              aria-label="Next month"
              className="inline-flex items-center justify-center gap-1.5 max-lg:h-11 max-lg:w-11 lg:px-3 lg:py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
            >
              <span className="max-lg:hidden">Next</span>
              <ArrowRight aria-hidden="true" className="h-4 w-4 flex-none" />
            </button>

            <SheetButton ref={filtersButtonRef} open={filtersOpen} onOpen={() => setFiltersOpen(true)} className="ml-auto">
              <ListFilter aria-hidden="true" className="h-4 w-4 flex-none" />
              Filters{filterCount > 0 && <small className="text-xs">({filterCount})</small>}
            </SheetButton>
          </div>

          {/* Day headers */}
          <div className="grid grid-cols-7 gap-1 mb-1 flex-shrink-0">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
              <div key={day} className="text-center font-semibold text-gray-600 dark:text-gray-400 py-0.5 text-xs">
                {day}
              </div>
            ))}
          </div>

          {/* Calendar days */}
          <div className="grid grid-cols-7 gap-1 flex-1" style={{ gridAutoRows: '1fr' }}>
          {days.map((day) => {
            const dateKey = format(day, 'yyyy-MM-dd');
            const dayConcerts = concertsByDate[dateKey] || [];
            const isCurrentDay = isToday(day);
            const isCurrentMonth = day.getMonth() === currentMonth.getMonth();
            const isPast = isBefore(day, startOfDay(new Date()));
            const isSelected = selectedDay && isSameDay(day, selectedDay);
            const dayStatus = strongestStatus(dayConcerts.map(c => c.status));

            return (
              <button
                key={day.toISOString()}
                aria-pressed={!!isSelected}
                aria-current={isCurrentDay ? 'date' : undefined}
                onClick={() => setSelectedDay(isSameDay(day, selectedDay || new Date('1970-01-01')) ? null : day)}
                className={`
                  h-full min-w-0 min-h-12 sm:min-h-[4.5rem] xl:min-h-0 p-1 sm:p-1.5 border rounded text-left align-top transition-all text-xs
                  ${isCurrentDay ? 'border-blue-500 ring-1 ring-blue-300' : 'border-gray-200 dark:border-gray-700'}
                  ${isPast ? 'bg-gray-50 dark:bg-gray-900' : ''}
                  ${dayConcerts.length > 0 && !isPast ? 'bg-green-50 dark:bg-green-900/20 hover:bg-green-100 dark:hover:bg-green-900/30' : 'hover:bg-gray-50 dark:hover:bg-gray-700'}
                  ${isSelected ? 'ring-2 ring-purple-500' : ''}
                  ${dayStatus === 'GOING' ? 'border-red-600 dark:border-red-400' : dayStatus === 'INTERESTED' ? 'border-amber-500' : ''}
                `}
              >
                <div className={`text-xs mb-0.5 ${isCurrentDay ? 'font-semibold text-blue-600 dark:text-blue-400' : isCurrentMonth ? 'font-semibold' : 'text-gray-500 dark:text-gray-400'}`}>
                  {format(day, 'd')}<span className="sr-only"> {dayDetails(day, dayConcerts)}</span>
                </div>

                {/* No room for a name on a phone: the mark of each concert, a dot for one without */}
                {dayConcerts.length > 0 && (
                  <div aria-hidden="true" className="flex h-3 items-center gap-0.5 sm:hidden">
                    {dayConcerts.slice(0, 3).map((concert) =>
                      isSaved(concert.status) ? (
                        <StatusIcon
                          key={concert.id}
                          status={concert.status}
                          filled
                          className={`h-3 w-3 ${concert.status === 'GOING' ? 'text-red-700 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}
                        />
                      ) : (
                        <span key={concert.id} className="mx-px h-2 w-2 flex-none rounded-full bg-blue-600 dark:bg-blue-400" />
                      )
                    )}
                  </div>
                )}
                {dayConcerts.length > 0 && (
                  <div aria-hidden="true" className="space-y-0.5 max-sm:hidden">
                    {dayConcerts.slice(0, 1).map((concert) => (
                      <div
                        key={concert.id}
                        className={`text-[10px] px-1 py-0.5 rounded truncate ${
                          concert.status === 'GOING'
                            ? 'bg-red-700 text-white dark:bg-red-400 dark:text-gray-950'
                            : concert.status === 'INTERESTED'
                            ? 'bg-amber-100 dark:bg-amber-900 text-amber-900 dark:text-amber-100'
                            : 'bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200'
                        }`}
                        title={`${isSaved(concert.status) ? `${STATUS_LABEL[concert.status]}: ` : ''}${concert.artist.name} - ${concert.eventName}`}
                      >
                        {isSaved(concert.status) && <><StatusIcon status={concert.status} filled className="inline w-2.5 h-2.5 mr-0.5 -mt-0.5" /></>}{concert.artist.name}
                      </div>
                    ))}
                    {dayConcerts.length > 1 && (
                      <div className="text-[10px] text-gray-500 dark:text-gray-400 pl-0.5">
                        +{dayConcerts.length - 1} more
                      </div>
                    )}
                  </div>
                )}
              </button>
            );
          })}
          </div>
        </div>

        {/* Right Column - Concerts List */}
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-3 sm:p-5 xl:overflow-y-auto">
          {selectedDay && selectedDayConcerts.length > 0 ? (
            <>
              <h2 className="text-lg font-bold pb-2 xl:mb-3 xl:sticky xl:-top-5 bg-white dark:bg-gray-800 xl:pt-5 z-10">
                Concerts on {format(selectedDay, 'MMMM d, yyyy')}
              </h2>
              <div className="space-y-2">
                {selectedDayConcerts.map((concert) => (
                  <div
                    key={concert.id}
                    className="bg-gray-50 dark:bg-gray-700 rounded-lg p-3 transition-colors"
                  >
                    <div className="flex items-start justify-between">
                      <Link href={`/concerts/${concert.id}`} className="min-w-0 flex-1 hover:opacity-80">
                        <StatusBadge status={concert.status} className="mb-2" />
                        <div className="text-sm font-semibold text-blue-600 dark:text-blue-400">
                          {concert.artist.name}
                        </div>
                        <h3 className="font-bold mb-1">{concert.eventName}</h3>
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          <MapPin aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-gray-500 dark:text-gray-400" />
                          {concert.venue}, {concert.cityMapping?.originalCity || 'Unknown'}, {concert.countryObj?.name}
                        </p>
                      </Link>
                      <a
                        href={concert.eventUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-4 px-3 py-1 bg-blue-600 text-white rounded text-sm hover:bg-blue-700"
                      >
                        Tickets
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between pb-3 xl:mb-3 xl:sticky xl:-top-5 bg-white dark:bg-gray-800 xl:pt-5 z-10">
                <h2 className="text-lg font-bold">
                  Upcoming Concerts ({upcomingConcerts.length})
                </h2>
                {pastConcerts.length > 0 && (
                  <button
                    onClick={() => setShowPastEvents(!showPastEvents)}
                    className="text-xs px-2 py-1 bg-gray-200 dark:bg-gray-700 rounded hover:bg-gray-300 dark:hover:bg-gray-600"
                  >
                    {showPastEvents ? 'Hide' : 'Show'} Past ({pastConcerts.length})
                  </button>
                )}
              </div>
              <div className="space-y-2">
                {upcomingConcerts.length === 0 ? (
                  <p className="text-gray-500 dark:text-gray-400">No upcoming concerts found.</p>
                ) : (
                  upcomingConcerts.map((concert) => {
                    const startDate = concertDay(concert.dateStart);

                    return (
                      <div
                        key={concert.id}
                        className="flex items-center gap-3 bg-gray-50 dark:bg-gray-700 rounded-lg p-3 transition-colors"
                      >
                        <div className="text-center min-w-12">
                          <div className="text-xl font-bold">{format(startDate, 'd')}</div>
                          <div className="text-xs text-gray-600 dark:text-gray-300">{format(startDate, 'MMM')}</div>
                        </div>
                        
                        <Link href={`/concerts/${concert.id}`} className="min-w-0 flex-1 hover:opacity-80">
                          <StatusBadge status={concert.status} className="mb-1" />
                          <div className="text-sm font-semibold text-blue-600 dark:text-blue-300">
                            {concert.artist.name}
                          </div>
                          <h3 className="font-bold">{concert.eventName}</h3>
                          <p className="text-sm text-gray-600 dark:text-gray-300">
                            <MapPin aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-gray-500 dark:text-gray-400" />
                          {concert.venue}, {concert.cityMapping?.originalCity || 'Unknown'}, {concert.countryObj?.name}
                          </p>
                        </Link>
                        
                        <a
                          href={concert.eventUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="max-sm:p-3.5 sm:px-3 sm:py-1.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-xs font-medium whitespace-nowrap"
                        >
                          <ExternalLink aria-hidden="true" className="h-4 w-4 sm:hidden" />
                          <span className="max-sm:sr-only">View Event</span>
                        </a>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Past Concerts */}
              {showPastEvents && pastConcerts.length > 0 && (
                <>
                  <h2 className="text-lg font-bold mt-4 mb-3 text-gray-500 dark:text-gray-400">
                    Past Concerts
                  </h2>
                  <div className="space-y-2 opacity-75">
                    {pastConcerts.map((concert) => {
                      const startDate = concertDay(concert.dateStart);

                      return (
                        <div
                          key={concert.id}
                          className="flex items-center gap-4 bg-gray-50 dark:bg-gray-700 rounded-lg p-4 transition-colors"
                        >
                          <div className="text-center min-w-16">
                            <div className="text-2xl font-bold">{format(startDate, 'd')}</div>
                            <div className="text-sm text-gray-600 dark:text-gray-300">{format(startDate, 'MMM')}</div>
                          </div>
                          
                          <Link href={`/concerts/${concert.id}`} className="min-w-0 flex-1 hover:opacity-80">
                            <StatusBadge status={concert.status} className="mb-1" />
                            <div className="text-sm font-semibold text-blue-600 dark:text-blue-300">
                              {concert.artist.name}
                            </div>
                            <h3 className="font-bold">{concert.eventName}</h3>
                            <p className="text-sm text-gray-600 dark:text-gray-300">
                              <MapPin aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-gray-500 dark:text-gray-400" />
                          {concert.venue}, {concert.cityMapping?.originalCity || 'Unknown'}, {concert.countryObj?.name}
                            </p>
                          </Link>
                          
                          <a
                            href={concert.eventUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="max-sm:p-3.5 sm:px-3 sm:py-1.5 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors text-xs font-medium whitespace-nowrap"
                          >
                            <ExternalLink aria-hidden="true" className="h-4 w-4 sm:hidden" />
                            <span className="max-sm:sr-only">View Event</span>
                          </a>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
