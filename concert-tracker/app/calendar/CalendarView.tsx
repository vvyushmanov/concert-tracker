'use client';

import { useEffect, useMemo, useState, useRef } from 'react';
import { ArrowLeft, ArrowRight, ExternalLink, ListFilter, MapPin } from 'lucide-react';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, isSameMonth, startOfWeek, endOfWeek, addMonths, isToday, isBefore, startOfDay } from 'date-fns';
import { concertDay, concertDayKey, isUpcoming, localDay, monthKey as keyOfMonth } from '@/lib/concertDates';
import { clearedOnCalendar, countryOptions, forCalendar, matchesFilters, pageFilterCount, withoutHome } from '@/lib/concertFilters';
import { followedArtistOptions } from '@/lib/concertList';
import { leadName } from '@/lib/concertRow';
import { isSaved, STATUS_LABEL, strongestStatus, type ConcertStatus } from '@/lib/concertStatus';
import { useViewerToday } from '@/lib/useViewerToday';
import { useConcertUrl } from '@/app/useConcertUrl';
import { useSavedMarksIn } from '@/app/useSavedMarks';
import { StatusBadge, StatusIcon } from '@/app/components/ConcertStatus';
import SharedFilters from '@/app/components/FilterControls';
import Sheet, { FilterSheetButtons, SheetButton } from '@/app/components/Sheet';
import Link from 'next/link';
import { usePastDays } from './usePastDays';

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
  /** Within the user's "closer to home" distance. */
  near: boolean;
  artistId: number;
  artist: {
    id: number;
    name: string;
  };
  artists?: {
    artistId: number;
    isPrimary: boolean;
    artist: { id: number; name: string; followed?: boolean; favorite?: boolean };
  }[];
};

type CalendarViewProps = {
  initialConcerts: Concert[];
  /** What "closer to home" means, null without a home city. */
  nearHome: string | null;
  /** The user has marked an artist as a favorite (#15). */
  hasFavorites: boolean;
  /** By lower-case code. */
  countryNames: Record<string, string>;
  /** Today as the server sees it; the browser switches to the viewer's own day. */
  serverToday: number;
};

/** What a day's button says to a screen reader after the number: on a phone the day shows only its marks. */
const dayDetails = (day: Date, concerts: Concert[]) =>
  concerts.length === 0
    ? format(day, 'MMMM')
    : `${format(day, 'MMMM')}: ${concerts.length} ${concerts.length === 1 ? 'concert' : 'concerts'}, ${concerts
        .map((c) => (isSaved(c.status) ? `${leadName(c)} (${STATUS_LABEL[c.status].toLowerCase()})` : leadName(c)))
        .join(', ')}`;

/** A concert in the list next to the calendar. */
function ListRow({ concert, past = false }: { concert: Concert; past?: boolean }) {
  const startDate = concertDay(concert.dateStart);
  return (
    <div className="flex items-center gap-3 bg-gray-50 dark:bg-gray-700 rounded-lg p-3 transition-colors">
      <div className="text-center min-w-12">
        <div className="text-xl font-bold">{format(startDate, 'd')}</div>
        <div className="text-xs text-gray-600 dark:text-gray-300">{format(startDate, 'MMM')}</div>
      </div>

      <Link href={`/concerts/${concert.id}`} className="min-w-0 flex-1 hover:opacity-80">
        <StatusBadge status={concert.status} className="mb-1" />
        <div className="text-sm font-semibold text-blue-600 dark:text-blue-300">
          {leadName(concert)}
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
        className={`max-sm:p-3.5 sm:px-3 sm:py-1.5 text-white rounded-lg transition-colors text-xs font-medium whitespace-nowrap ${
          past ? 'bg-gray-600 hover:bg-gray-700' : 'bg-blue-600 hover:bg-blue-700'
        }`}
      >
        <ExternalLink aria-hidden="true" className="h-4 w-4 sm:hidden" />
        <span className="max-sm:sr-only">View Event</span>
      </a>
    </div>
  );
}

export default function CalendarView({ initialConcerts, nearHome, hasFavorites, countryNames, serverToday }: CalendarViewProps) {
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersButtonRef = useRef<HTMLButtonElement>(null);

  const today = useViewerToday(serverToday);

  // The filters are those of the list and the map (lib/concertFilters.ts). The open month is in the
  // URL too, so it is there again on the way back from a concert (#155); without one it is this month.
  const { filters: urlFilters, setFilters, month: urlMonth, setMonth } = useConcertUrl();
  const thisMonth = startOfMonth(concertDay(today));
  const currentMonth = urlMonth ?? thisMonth;

  // Calendar calculations
  const monthStart = startOfMonth(currentMonth);
  const monthEnd = endOfMonth(currentMonth);
  const calendarStart = startOfWeek(monthStart);
  const calendarEnd = endOfWeek(monthEnd);
  const days = eachDayOfInterval({ start: calendarStart, end: calendarEnd });
  const monthKey = keyOfMonth(currentMonth);
  /** The whole month is over: the list has its concerts instead of the upcoming ones. */
  const monthOver = localDay(monthEnd) < today;

  // The page has the concerts from today on; the days before are loaded with their month.
  const { state: pastDays, lists: pastLists, retry } = usePastDays<Concert>(localDay(calendarStart), localDay(calendarEnd), serverToday);
  const lists = useMemo(() => [initialConcerts, ...pastLists], [initialConcerts, pastLists]);
  const concerts = useSavedMarksIn(lists);

  const filters = useMemo(() => forCalendar(nearHome ? urlFilters : withoutHome(urlFilters)), [urlFilters, nearHome]);
  const filteredConcerts = useMemo(() => concerts.filter((c) => matchesFilters(c, filters, today)), [concerts, filters, today]);
  const countries = useMemo(() => {
    const inMonth = (c: Concert) => concertDayKey(c.dateStart).startsWith(monthKey);
    const upcoming = concerts.filter((c) => isUpcoming(c, today));
    if (!monthOver) return countryOptions(filters.past ? concerts.filter((c) => isUpcoming(c, today) || inMonth(c)) : upcoming, filters, today, countryNames);
    // Counted in this month; a country without a concert in it can still be chosen.
    const others = new Set(upcoming.map((c) => c.countryObj?.code.toLowerCase() ?? '').filter(Boolean));
    return countryOptions(concerts.filter(inMonth), filters, today, countryNames, Array.from(others));
  }, [concerts, filters, today, countryNames, monthKey, monthOver]);
  const artistNames = useMemo(() => followedArtistOptions(concerts).map((a) => a.name), [concerts]);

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

  // The list: what is upcoming with, on demand, what is over in the open month; or a past month's concerts
  const upcomingConcerts = filteredConcerts.filter(c => isUpcoming(c, today));
  const monthConcerts = filteredConcerts.filter(c => concertDayKey(c.dateStart).startsWith(monthKey));
  const pastConcerts = monthConcerts.filter(c => !isUpcoming(c, today));
  const listed = monthOver ? monthConcerts : upcomingConcerts;
  const allListed = !monthOver || pastDays === 'ready';

  // What "Show Past" adds is under a list that can be long: the button leads there.
  const pastHeadingRef = useRef<HTMLHeadingElement>(null);
  const pastWanted = useRef(false);
  useEffect(() => {
    if (pastWanted.current && filters.past) pastHeadingRef.current?.focus();
    pastWanted.current = false;
  }, [filters.past]);
  const togglePast = () => {
    pastWanted.current = !filters.past;
    setFilters((now) => ({ past: !now.past }));
  };

  const moveMonth = (by: number) =>
    setMonth((now) => {
      const next = addMonths(now ?? thisMonth, by);
      return isSameMonth(next, thisMonth) ? null : next;
    });
  // A day of the month before would stay in the list's place.
  const [selectedIn, setSelectedIn] = useState(monthKey);
  if (selectedIn !== monthKey) {
    setSelectedIn(monthKey);
    setSelectedDay(null);
  }

  const filterCount = pageFilterCount(filters);
  const clearFilters = () => setFilters(clearedOnCalendar);
  /** What an empty list says, with the way out when it is the filters'. */
  const nothing = (what: string) =>
    filterCount > 0 ? (
      <>
        {what} match.{' '}
        <button type="button" onClick={clearFilters} className="font-semibold text-red-700 underline underline-offset-[3px] dark:text-red-400">
          Clear filters
        </button>
      </>
    ) : (
      `${what}.`
    );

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
            Show {allListed ? `${listed.length} ${listed.length === 1 ? 'concert' : 'concerts'}` : 'concerts'}
          </FilterSheetButtons>
        }
      >
        <h2 className="max-lg:hidden text-lg font-bold mb-4">Filters</h2>
        
        <div className="space-y-4">
          <SharedFilters
            filters={filters}
            onChange={setFilters}
            countries={countries}
            artistNames={artistNames}
            nearHome={nearHome}
            hasFavorites={hasFavorites}
          />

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
              onClick={() => moveMonth(-1)}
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
              onClick={() => moveMonth(1)}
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

          {pastDays === 'failed' && (
            <p role="alert" className="mb-2 flex flex-shrink-0 flex-wrap items-center gap-x-3 text-sm text-red-700 dark:text-red-400">
              Couldn&apos;t load past concerts.
              <button type="button" onClick={retry} className="max-lg:min-h-11 font-semibold underline underline-offset-[3px]">
                Try again
              </button>
            </p>
          )}

          {/* Day headers */}
          <div className="grid grid-cols-7 gap-1 mb-1 flex-shrink-0">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
              <div key={day} className="text-center font-semibold text-gray-600 dark:text-gray-400 py-0.5 text-xs">
                {day}
              </div>
            ))}
          </div>

          {/* Calendar days */}
          <div className="relative grid grid-cols-7 gap-1 flex-1" style={{ gridAutoRows: '1fr' }}>
          {/* Over the days: they stay where they are when it goes */}
          <div role="status" className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
            {pastDays === 'loading' && (
              <span className="rounded-full bg-gray-900 px-4 py-2 text-sm font-semibold text-white shadow-lg dark:bg-gray-100 dark:text-gray-900">
                Loading past concerts…
              </span>
            )}
          </div>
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
                        title={`${isSaved(concert.status) ? `${STATUS_LABEL[concert.status]}: ` : ''}${leadName(concert)} - ${concert.eventName}`}
                      >
                        {isSaved(concert.status) && <><StatusIcon status={concert.status} filled className="inline w-2.5 h-2.5 mr-0.5 -mt-0.5" /></>}{leadName(concert)}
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
                          {leadName(concert)}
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
                        {isUpcoming(concert, today) ? 'Tickets' : 'View Event'}
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : monthOver ? (
            <>
              <h2 className="text-lg font-bold pb-3 xl:mb-3 xl:sticky xl:-top-5 bg-white dark:bg-gray-800 xl:pt-5 z-10">
                Concerts in {format(currentMonth, 'MMMM yyyy')}{allListed && ` (${monthConcerts.length})`}
              </h2>
              <div className="space-y-2">
                {monthConcerts.map((concert) => <ListRow key={concert.id} concert={concert} past={!isUpcoming(concert, today)} />)}
              </div>
              {pastDays !== 'ready' ? (
                <p className="text-gray-600 dark:text-gray-400">{pastDays === 'loading' ? 'Loading…' : "Couldn't be loaded."}</p>
              ) : monthConcerts.length === 0 && (
                <p className="text-gray-600 dark:text-gray-400">{nothing('No concerts')}</p>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center justify-between pb-3 xl:mb-3 xl:sticky xl:-top-5 bg-white dark:bg-gray-800 xl:pt-5 z-10">
                <h2 className="text-lg font-bold">
                  Upcoming Concerts ({upcomingConcerts.length})
                </h2>
                {pastConcerts.length > 0 && (
                  <button
                    onClick={togglePast}
                    className="text-xs px-2 py-1 bg-gray-200 dark:bg-gray-700 rounded hover:bg-gray-300 dark:hover:bg-gray-600"
                  >
                    {filters.past ? 'Hide' : 'Show'} Past ({pastConcerts.length})
                  </button>
                )}
              </div>
              <div className="space-y-2">
                {upcomingConcerts.length === 0 ? (
                  <p className="text-gray-600 dark:text-gray-400">{nothing('No upcoming concerts')}</p>
                ) : (
                  upcomingConcerts.map((concert) => <ListRow key={concert.id} concert={concert} />)
                )}
              </div>

              {/* The past concerts of the open month */}
              {filters.past && pastConcerts.length > 0 && (
                <section aria-labelledby="past-heading">
                  <h2 id="past-heading" ref={pastHeadingRef} tabIndex={-1} className="text-lg font-bold mt-4 mb-3 text-gray-600 dark:text-gray-400 outline-none">
                    Past Concerts
                  </h2>
                  <div className="space-y-2">
                    {pastConcerts.map((concert) => <ListRow key={concert.id} concert={concert} past />)}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
