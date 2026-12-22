'use client';

/**
 * One tour in the Tours view (#44): who, what, when, where the closest date is,
 * and all the dates behind a button. A single concert or a festival shows its
 * one date at once.
 */

import Image from 'next/image';
import { format } from 'date-fns';
import { StatusButtons, StatusIcon } from './components/ConcertStatus';
import { DelistedBadge } from './components/Delisted';
import { distanceColor, FlightPrice, FlightTime, TicketPrice } from './components/DistanceFromHome';
import type { ConcertRowData } from './ConcertRow';
import rowStyles from './ConcertRow.module.css';
import styles from './TourCard.module.css';
import { concertDay, concertDayKey, isSingleDay } from '@/lib/concertDates';
import { artistsLabel, eventLine, formatPrice, isFestival, lowestPrice, ROW_MAX_ARTISTS, rowArtists } from '@/lib/concertRow';
import { isSaved, STATUS_LABEL, type ConcertStatus, type SavedStatus } from '@/lib/concertStatus';
import { formatFlight, formatKm } from '@/lib/distance';
import { closestDate, listedDates, tourArtists, type Tour } from '@/lib/tours';

const MAX_SAVED = 2;
const muted = 'text-gray-600 dark:text-gray-400';
const newTag =
  'mr-1.5 text-[11px] font-bold uppercase tracking-wide text-blue-800 dark:text-blue-300 bg-blue-100 dark:bg-blue-950 rounded px-1 py-px whitespace-nowrap';
const countryTag = 'flex-none no-underline text-xs font-bold border border-gray-300 dark:border-gray-600 rounded px-1';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface TourCardProps {
  tour: Tour<ConcertRowData>;
  query: string;
  expanded: boolean;
  onToggle: () => void;
  selectedId: number | null;
  /** The user has a home city. */
  showDistance: boolean;
  showNews: boolean;
  onOpen: (id: number, opener: HTMLElement) => void;
  onSetStatus: (concert: ConcertRowData, next: ConcertStatus) => void;
}

/** "1,388 km · ✈ 2.7 h". */
function Distance({ concert, mark }: { concert: ConcertRowData; mark: boolean }) {
  const km = concert.distanceKm;
  if (km === null) return <span>distance unknown</span>;
  const near = mark && concert.near;
  return (
    <span>
      <span className={`${distanceColor(near)} ${formatFlight(km) ? styles.km : ''}`}>
        {formatKm(km)}
        {formatFlight(km) && ' · '}
      </span>
      <FlightTime km={km} flight={concert.flight} near={near} />
    </span>
  );
}

const ticketOf = (concert: ConcertRowData, icon: boolean) => {
  const price = lowestPrice(concert.ticketLinks, concert.eventUrl);
  return price && <TicketPrice price={formatPrice(price)} icon={icon} />;
};

/** The distance and the prices of a date: on one line, or one over the other (TourCard.module.css). */
function DateMeta({ concert, mark, showDistance }: { concert: ConcertRowData; mark: boolean; showDistance: boolean }) {
  const km = showDistance ? concert.distanceKm : null;
  const near = mark && concert.near;
  const real = km !== null ? concert.flight : null;
  const ticket = ticketOf(concert, !!real);
  const flight = km !== null && formatFlight(km) && <FlightTime km={km} flight={real} near={near} />;
  return (
    <>
      <p className={`${styles.metaLine} ${muted} whitespace-nowrap`}>
        {showDistance && (
          <span>
            {km === null ? 'distance unknown' : <span className={distanceColor(near)}>{formatKm(km)}</span>}
            {(flight || ticket) && ' ·'}
          </span>
        )}
        {(flight || ticket) && (
          <span className="truncate">
            {flight}
            {/* The ticket price is on the city's line then. */}
            {real ? <> <FlightPrice flight={real} /></> : flight && ticket && ' · '}
            {!real && ticket}
          </span>
        )}
      </p>
      <p className={`${styles.metaColumn} text-[13px] leading-snug ${muted} whitespace-nowrap`}>
        {showDistance && <Distance concert={concert} mark={mark} />}
        {(real || ticket) && (
          <span className="block">
            {real && <FlightPrice flight={real} icon />}
            {real && ticket && ' · '}
            {!real && ticket && 'from '}
            {ticket}
          </span>
        )}
      </p>
    </>
  );
}

/** "4–20 Feb 2027", "20 Mar – 2 Apr 2027", "28 Dec 2026 – 2 Jan 2027"; one day: "4 Feb 2027". */
function span(from: Date, to: Date): string {
  if (from.getTime() === to.getTime()) return format(from, 'd MMM yyyy');
  if (format(from, 'yyyy') !== format(to, 'yyyy')) return `${format(from, 'd MMM yyyy')} – ${format(to, 'd MMM yyyy')}`;
  if (format(from, 'MM') !== format(to, 'MM')) return `${format(from, 'd MMM')} – ${format(to, 'd MMM yyyy')}`;
  return `${format(from, 'd')}–${format(to, 'd MMM yyyy')}`;
}

function Country({ country }: { country: ConcertRowData['countryObj'] }) {
  if (!country?.code) return null;
  return (
    <abbr title={country.name} className={countryTag}>
      {country.code.toUpperCase()}
    </abbr>
  );
}

export default function TourCard({ tour, query, expanded, onToggle, selectedId, showDistance, showNews, onOpen, onSetStatus }: TourCardProps) {
  const { dates, matching } = tour;
  const first = dates[0];
  const last = dates[dates.length - 1];
  const single = dates.length === 1;
  const names = tourArtists(dates, query);
  const who = artistsLabel(names, ROW_MAX_ARTISTS + 1);
  const festival = isFestival(first);
  const what = festival ? first.eventName : eventLine(first, names.slice(0, ROW_MAX_ARTISTS + 1));
  const listed = listedDates(matching);
  const closest = showDistance ? closestDate(listed) : null;
  const next = closest ?? listed[0];
  // Every country, the closest first: "+2" would hide the one that matters.
  const far = (c: ConcertRowData) => (showDistance ? (c.distanceKm ?? Infinity) : 0);
  const countries = new Map(
    [...dates].sort((a, b) => (far(a) === far(b) ? 0 : far(a) < far(b) ? -1 : 1)).map((c) => [c.countryObj?.code, c.countryObj])
  );
  const saved = dates.filter((c) => isSaved(c.status));
  const gone = dates.filter((c) => c.delistedAt != null).length;
  const fresh = showNews ? dates.filter((c) => c.news) : [];
  // Not "all of the dates": one the source has dropped since is no news.
  const newTour = fresh.length > 0 && fresh.every((c) => c.news === 'tour');
  const listId = `tour-${first.id}`;
  const matches = new Set(matching.map((c) => c.id));

  return (
    <article
      className={`${styles.card} ${single ? styles.single : 'hover:border-gray-400 dark:hover:border-gray-500'} rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-3 md:p-3.5`}
    >
      {first.imageUrl ? (
        <Image src={first.imageUrl} alt="" width={80} height={80} sizes="80px" className={`${styles.poster} bg-gray-200 dark:bg-gray-700`} />
      ) : (
        <span aria-hidden="true" className={`${styles.poster} bg-gray-200 dark:bg-gray-700`} />
      )}

      <div className={`${styles.head} min-w-0`}>
        <h3 className="text-base md:text-lg font-bold leading-snug">{who}</h3>
        {(what || fresh.length > 0) && (
          <p className={`text-sm ${muted}`}>
            {fresh.length > 0 && (
              <span className={newTag}>{single ? 'New' : newTour ? 'New tour' : plural(fresh.length, 'extra date', 'extra dates')}</span>
            )}
            {festival && (
              <span className="mr-1.5 text-[11px] font-bold uppercase tracking-wide text-purple-800 dark:text-purple-300 bg-purple-100 dark:bg-purple-950 rounded px-1 py-px">
                Festival
              </span>
            )}
            {what}
          </p>
        )}
        {!single && (
          <>
            <p className={`text-sm ${muted}`}>
              <b className="font-semibold text-gray-900 dark:text-gray-100">{span(concertDay(first.dateStart), concertDay(last.dateStart))}</b> ·{' '}
              {matching.length < dates.length
                ? `${matching.length} of ${dates.length} dates ${matching.length === 1 ? 'matches' : 'match'}`
                : `${dates.length} dates`}
              {gone > 0 && <span className="text-amber-800 dark:text-amber-300"> · {gone} no longer listed</span>}
            </p>
            <div className={`mt-1 flex flex-wrap items-center gap-1 ${muted}`}>
              <span className="sr-only">Countries: </span>
              {Array.from(countries, ([code, country]) => (
                <Country key={code ?? ''} country={country} />
              ))}
              {saved.slice(0, MAX_SAVED).map((c) => (
                <span
                  key={c.id}
                  className={`inline-flex items-center gap-1 rounded px-1.5 text-xs leading-[18px] font-bold ${
                    c.status === 'GOING' ? 'bg-red-700 text-white dark:bg-red-400 dark:text-gray-950' : 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
                  }`}
                >
                  <StatusIcon status={c.status as SavedStatus} filled className="w-3 h-3" />
                  <span className="sr-only">{STATUS_LABEL[c.status as SavedStatus]}: </span>
                  {c.cityMapping.originalCity}, {format(concertDay(c.dateStart), 'd MMM')}
                </span>
              ))}
              {saved.length > MAX_SAVED && <span className="text-xs font-bold">+{saved.length - MAX_SAVED} saved</span>}
            </div>
          </>
        )}
      </div>

      {!single && (
        <p className={`${styles.closest} text-sm max-md:mt-1 ${muted}`}>
          {closest ? 'Closest' : 'Next'}{' '}
          <b className="font-semibold text-gray-900 dark:text-gray-100">
            {next.cityMapping.originalCity} {next.countryObj?.code?.toUpperCase()}
          </b>{' '}
          · <span className={styles.weekday}>{format(concertDay(next.dateStart), 'EEE')} </span>
          {format(concertDay(next.dateStart), 'd MMM')}
          {closest && (
            <>
              <span className={styles.dot}> · </span>
              <span className={styles.distance}>
                <Distance concert={closest} mark />
                {closest.flight && <> <FlightPrice flight={closest.flight} /></>}
              </span>
            </>
          )}
        </p>
      )}

      {!single && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={onToggle}
          className={`${styles.toggle} inline-flex items-center justify-end gap-1.5 text-sm font-semibold`}
        >
          <span className={styles.toggleText}>{expanded ? 'Hide dates' : `Show ${dates.length} dates`}</span>
          <span className="sr-only">
            {expanded ? 'Hide' : 'Show'} the dates of {who}
          </span>
          <svg aria-hidden="true" viewBox="0 0 24 24" className={`w-5 h-5 flex-none transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      )}

      {(single || expanded) && (
        <ul id={listId} className={`${styles.dates} ${single ? 'mt-1 -mb-1' : 'mt-3 -mb-1.5'} bg-white dark:bg-gray-800 border-t border-gray-200 dark:border-gray-700`}>
          {dates.map((c) => {
            const start = concertDay(c.dateStart);
            const end = concertDay(c.dateEnd);
            const oneDay = isSingleDay(c);
            const city = c.cityMapping.originalCity;
            const lineup = rowArtists(c, query);
            const out = !matches.has(c.id);
            const delistedId = c.delistedAt != null ? `tour-delisted-${c.id}` : undefined;
            return (
              <li
                key={c.id}
                className={`${styles.date} border-b border-gray-200 dark:border-gray-700 last:border-b-0 ${
                  c.id === selectedId ? 'bg-blue-50 dark:bg-blue-950' : 'hover:bg-gray-50 dark:hover:bg-gray-700/40'
                }`}
              >
                <time dateTime={concertDayKey(c.dateStart)} className={`${styles.day} leading-tight`}>
                  <span className={`block text-sm font-semibold ${out ? muted : ''}`}>
                    {oneDay ? (
                      format(start, 'd MMM')
                    ) : format(start, 'MM') === format(end, 'MM') ? (
                      <span className="whitespace-nowrap">{`${format(start, 'd')}–${format(end, 'd MMM')}`}</span>
                    ) : (
                      // Two months don't fit the column: one over the other.
                      <>
                        <span className="block whitespace-nowrap">{format(start, 'd MMM')} –</span>
                        <span className="block whitespace-nowrap">{format(end, 'd MMM')}</span>
                      </>
                    )}
                  </span>
                  {/* The head of a tour has the year. */}
                  <span className={`block text-xs ${muted}`}>
                    {oneDay ? format(start, 'EEE') : `${format(start, 'EEE')}–${format(end, 'EEE')}`}
                    {single && ` ${format(start, 'yyyy')}`}
                  </span>
                </time>
                <div className={`${styles.place} min-w-0 leading-snug`}>
                  <p className="flex items-baseline gap-1.5 whitespace-nowrap">
                    <button
                      type="button"
                      data-concert-open={c.id}
                      aria-describedby={delistedId}
                      onClick={(e) => onOpen(c.id, e.currentTarget)}
                      className={`${rowStyles.open} truncate text-left text-sm ${out ? muted : 'font-semibold'}`}
                    >
                      {city}
                    </button>
                    <span className={`flex ${muted}`}>
                      <Country country={c.countryObj} />
                    </span>
                    {showDistance && c.distanceKm !== null && c.flight && (
                      <span className={`${styles.ticketInline} flex-none text-[13px] ${muted}`}>{ticketOf(c, true)}</span>
                    )}
                    {!single && !newTour && showNews && c.news && <span className={newTag}>New</span>}
                  </p>
                  <p className={`text-[13px] ${muted} truncate`}>
                    {c.venue}
                    {lineup.length < names.length && !single && ` · ${artistsLabel(lineup)}`}
                    {out && <span className="sr-only"> (outside your filters)</span>}
                  </p>
                  {delistedId && (
                    <p className="flex my-0.5">
                      <DelistedBadge id={delistedId} />
                    </p>
                  )}
                </div>
                <DateMeta concert={c} mark={!out} showDistance={showDistance} />
                <StatusButtons
                  variant="row"
                  status={c.status}
                  onChange={(s) => onSetStatus(c, s)}
                  concert={`${who}, ${city}, ${format(start, 'd MMM')}`}
                  className={rowStyles.status}
                />
              </li>
            );
          })}
        </ul>
      )}
    </article>
  );
}
