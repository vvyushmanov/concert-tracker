'use client';

/** What comes after "I'm going" (#232): the concert in one's own calendar, the way to it, a bed nearby (#244). Links only, no account; the calendar "Concerts" (#237) needs one. */
import Link from 'next/link';
import { BedDouble, CalendarCheck, CalendarPlus, ChevronDown, Route } from 'lucide-react';
import { calendarEvent, googleCalendarUrl, type CalendarConcert } from '@/lib/calendarEvent';
import { viewerToday } from '@/lib/concertDates';
import { airbnbUrl, bookingUrl, hotelsUrl, routeUrl, stayFor } from '@/lib/concertLinks';
import type { ConcertStatus } from '@/lib/concertStatus';
import { searchDays, type FlightInfo } from '@/lib/flights/view';
import Dropdown from './Dropdown';

const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const button = `flex min-h-11 flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-gray-200 bg-white px-2 text-sm font-semibold text-gray-900 transition-colors hover:border-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100 ${focus}`;
const item = `block rounded-md px-3 py-2.5 text-sm font-semibold hover:bg-gray-100 dark:hover:bg-gray-700 ${focus}`;
const about = 'block text-xs font-normal text-gray-600 dark:text-gray-300';
const icon = 'h-4 w-4 flex-none';
/** The margin: the bar at the bottom covers the page there. */
const menu = 'absolute top-full z-20 mt-1 w-64 scroll-mb-20 rounded-lg border border-gray-200 bg-white p-1 shadow-lg dark:border-gray-600 dark:bg-gray-800';
const toVenue = 'Route to the venue in Google Maps';
const newTab = { target: '_blank', rel: 'noopener noreferrer' };
/** On a small phone a menu may open below the edge of the screen. */
const intoView = (opened: HTMLDivElement | null) => opened?.scrollIntoView({ block: 'nearest' });
const chevron = <ChevronDown aria-hidden="true" className="-ml-1 hidden h-3.5 w-3.5 flex-none text-gray-500 min-[390px]:block dark:text-gray-400" />;

interface Planned extends CalendarConcert {
  status: ConcertStatus;
  /** Does what the user is Going to get into their Google Calendar by itself? null: it can't on this server. */
  googleCalendar: 'on' | 'off' | null;
  flights: FlightInfo | null;
}

/** Where to look for a bed. The nights are the ones of the flight shown, if there is one. */
function Beds({ concert, close }: { concert: Planned; close: () => void }) {
  const stay = stayFor(concert, viewerToday());
  const city = `In ${concert.cityMapping.originalCity}`;
  const near = routeUrl(concert) ? 'Near the venue' : city;
  const days = searchDays(stay.from, stay.to);
  const sites = [
    ['Google Maps', hotelsUrl(concert), near],
    ['Booking.com', bookingUrl(concert, stay), `${city}, ${days}`],
    ['Airbnb', airbnbUrl(concert, stay), `${near}, ${days}`],
  ];
  return (
    <div ref={intoView} className={`${menu} right-0`}>
      {sites.map(([site, href, where]) => (
        <a key={site} href={href} {...newTab} onClick={close} className={item}>
          {site}
          <span className={about}>{where}</span>
        </a>
      ))}
    </div>
  );
}

/** For a concert that isn't over. In the browser only: the link in the entry leads to the address this page was opened at. */
export default function PlanButtons({ concert, className = '' }: { concert: Planned; className?: string }) {
  const route = routeUrl(concert);
  const byItself = concert.googleCalendar === 'on' && concert.status === 'GOING';
  const CalendarIcon = byItself ? CalendarCheck : CalendarPlus;
  return (
    <div role="group" aria-label="Plan it" className={`flex flex-wrap gap-2 ${className}`}>
      <div className="flex-auto">
        <Dropdown
          label="Calendar: add this concert to yours"
          buttonClassName={`${button} w-full`}
          button={
            <>
              <CalendarIcon aria-hidden="true" className={icon} />
              Calendar
              {chevron}
            </>
          }
        >
          {(close) => (
            <div ref={intoView} className={`${menu} left-0`}>
              {byItself ? (
                <Link href="/settings?tab=calendar" onClick={close} className={item}>
                  In your Google Calendar
                  <span className={about}>“Concerts” has what you&apos;re Going to</span>
                </Link>
              ) : (
                <a href={googleCalendarUrl(calendarEvent(concert, window.location.origin))} {...newTab} onClick={close} className={item}>
                  Google Calendar
                  {concert.googleCalendar === 'on' && <span className={about}>Or mark it as Going: it gets into “Concerts” by itself</span>}
                </a>
              )}
              <a href={`/api/concerts/${concert.id}/calendar`} onClick={close} className={item}>
                Apple, Outlook, others
                <span className={about}>A calendar file to open</span>
              </a>
              <p className="px-3 pb-2 pt-1 text-xs text-gray-600 dark:text-gray-400">Added for the whole day: the start time isn&apos;t known here.</p>
              {concert.googleCalendar === 'off' && (
                <Link href="/settings?tab=calendar" onClick={close} className={`${item} border-t border-gray-200 text-blue-700 dark:border-gray-600 dark:text-blue-400`}>
                  Add them automatically
                  <span className={about}>Every concert you&apos;re Going to, in Google Calendar</span>
                </Link>
              )}
            </div>
          )}
        </Dropdown>
      </div>
      {route && (
        <a href={route} {...newTab} title={toVenue} aria-label={toVenue} className={button}>
          <Route aria-hidden="true" className={icon} />
          Route
        </a>
      )}
      <div className="flex-auto">
        <Dropdown
          label="Hotels and flats for this concert"
          buttonClassName={`${button} w-full`}
          button={
            <>
              <BedDouble aria-hidden="true" className={icon} />
              Hotels
              {chevron}
            </>
          }
        >
          {(close) => <Beds concert={concert} close={close} />}
        </Dropdown>
      </div>
    </div>
  );
}
