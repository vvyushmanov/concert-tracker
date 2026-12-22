'use client';

import Image from 'next/image';
import { format } from 'date-fns';
import { concertDay, concertDayKey, isSingleDay } from '@/lib/concertDates';
import {
  artistsLabel,
  eventLine,
  formatPrice,
  isFestival,
  lowestPrice,
  ROW_MAX_ARTISTS,
  rowArtists,
  type RowConcert,
} from '@/lib/concertRow';
import type { ConcertStatus } from '@/lib/concertStatus';
import type { News } from '@/lib/news';
import type { FlightBrief } from '@/lib/flights/view';
import { formatFlight, formatKm } from '@/lib/distance';
import { distanceColor, FlightPrice, FlightTime, TicketPrice } from './components/DistanceFromHome';
import { StatusButtons } from './components/ConcertStatus';
import { DelistedBadge } from './components/Delisted';
import styles from './ConcertRow.module.css';

export interface ConcertRowData extends RowConcert {
  id: number;
  eventUrl: string;
  imageUrl: string | null;
  venue: string;
  dateEnd: number;
  /** Set once the source stopped listing it (lib/delisted.ts). */
  delistedAt: number | null;
  status: ConcertStatus;
  distanceKm: number | null;
  near: boolean;
  flight?: FlightBrief | null;
  news?: News | null;
  cityMapping: { originalCity: string };
  countryObj?: { name: string; code: string } | null;
}

interface ConcertRowProps {
  concert: ConcertRowData;
  /** The search text: an artist it matches comes first in the row. */
  query: string;
  /** Rows sit under month headers: the date shows the day only. */
  underMonth: boolean;
  selected: boolean;
  past?: boolean;
  /** The user has a home city: rows show how far the concert is (#38). */
  showDistance?: boolean;
  /** Mark the concerts closer to home; off when the list has only those. */
  markNear?: boolean;
  /** Mark the concerts added since the user's last visit (#40). */
  showNews?: boolean;
  onOpen: (id: number, opener: HTMLElement) => void;
  onSetStatus: (concert: ConcertRowData, next: ConcertStatus) => void;
}

export default function ConcertRow({
  concert,
  query,
  underMonth,
  selected,
  past = false,
  showDistance = false,
  markNear = true,
  showNews = false,
  onOpen,
  onSetStatus,
}: ConcertRowProps) {
  const start = concertDay(concert.dateStart);
  const end = concertDay(concert.dateEnd);
  const singleDay = isSingleDay(concert);
  const names = rowArtists(concert, query);
  const who = artistsLabel(names);
  const festival = isFestival(concert);
  // Compare with the names the row shows: a headliner behind "+N" is named.
  const what = festival ? concert.eventName : eventLine(concert, names.slice(0, ROW_MAX_ARTISTS));
  const price = lowestPrice(concert.ticketLinks, concert.eventUrl);
  const city = concert.cityMapping.originalCity;
  const countryCode = concert.countryObj?.code?.toUpperCase();
  const crossMonth = !singleDay && format(start, 'yyyy-MM') !== format(end, 'yyyy-MM');
  // The small line: weekdays, or the months when a range crosses one.
  const weekday = singleDay
    ? format(start, 'EEE')
    : crossMonth
      ? `${format(start, 'MMM')}–${format(end, 'MMM')}`
      : `${format(start, 'EEE')}–${format(end, 'EEE')}`;
  const fullDate = singleDay
    ? format(start, 'EEEE d MMMM yyyy')
    : `${format(start, 'EEEE d MMMM')} – ${format(end, 'EEEE d MMMM yyyy')}`;
  const shortDate = format(start, 'd MMM');
  // Over: there is no trip left to warn about.
  const delistedId = concert.delistedAt != null && !past ? `delisted-${concert.id}` : undefined;
  const km = showDistance ? concert.distanceKm : null;
  const near = markNear && concert.near;
  const length = km === null ? <span>distance unknown</span> : <span className={distanceColor(near)}>{formatKm(km)}</span>;
  const real = km !== null ? concert.flight : null;
  const flight = km !== null && formatFlight(km) && <FlightTime km={km} flight={real} near={near} />;
  const ticket = price && <TicketPrice price={formatPrice(price)} icon={!!real} />;
  // "Extra", not "new" date: that would read as "moved".
  const newBadge = showNews && concert.news && (
    <span className="mr-1.5 text-[11px] leading-4 font-bold uppercase tracking-wide text-blue-800 dark:text-blue-300 bg-blue-100 dark:bg-blue-950 rounded px-1 py-px">
      {festival ? 'New' : concert.news === 'tour' ? 'New tour' : 'Extra date'}
    </span>
  );
  // Under a month header (h3) the row title is an h4; otherwise an h3.
  const Title = underMonth ? 'h4' : 'h3';

  return (
    <article
      className={`${styles.row} ${showDistance ? styles.withDistance : ''} border-b border-gray-200 dark:border-gray-700 ${
        selected ? 'bg-blue-50 dark:bg-blue-950' : 'hover:bg-white dark:hover:bg-gray-800'
      }`}
    >
      <time dateTime={concertDayKey(concert.dateStart)} className={styles.date}>
        <span
          aria-hidden="true"
          className={`block font-bold tabular-nums whitespace-nowrap ${singleDay ? 'text-2xl' : 'text-lg tracking-tight'}`}
        >
          {singleDay ? format(start, 'dd') : `${format(start, 'd')}–${format(end, 'd')}`}
        </span>
        <span aria-hidden="true" className="block mt-0.5 text-xs font-semibold text-gray-600 dark:text-gray-400 whitespace-nowrap">
          {/* Without a month header, the month and year take the weekday's place. */}
          {underMonth || crossMonth ? weekday : format(start, "MMM ''yy")}
        </span>
        {!underMonth && crossMonth && (
          <span aria-hidden="true" className="block text-xs font-semibold text-gray-600 dark:text-gray-400">
            {format(start, "''yy")}
          </span>
        )}
        <span className="sr-only">{fullDate}</span>
      </time>

      {concert.imageUrl ? (
        <Image
          src={concert.imageUrl}
          alt=""
          width={48}
          height={48}
          sizes="48px"
          className={`${styles.thumb} bg-gray-200 dark:bg-gray-700 ${past ? 'grayscale' : ''}`}
        />
      ) : (
        <span aria-hidden="true" className={`${styles.thumb} bg-gray-200 dark:bg-gray-700`} />
      )}

      <div className={`${styles.who} min-w-0`}>
        {newBadge && <p className={`${styles.newAbove} leading-4`}>{newBadge}</p>}
        <Title className="text-base font-bold leading-snug">
          <button
            type="button"
            data-concert-open={concert.id}
            aria-describedby={delistedId}
            onClick={(e) => onOpen(concert.id, e.currentTarget)}
            className={`${styles.open} block w-full truncate text-left`}
          >
            {who}
          </button>
        </Title>
        {delistedId && (
          // A line of its own: beside the event it would leave a phone no room for the name.
          <p className="flex my-0.5">
            <DelistedBadge id={delistedId} />
          </p>
        )}
        {what ? (
          <p className="text-sm text-gray-600 dark:text-gray-400 truncate">
            {newBadge && <span className={styles.newInline}>{newBadge}</span>}
            {festival && (
              <span className="mr-1.5 text-[11px] font-bold uppercase tracking-wide text-purple-800 dark:text-purple-300 bg-purple-100 dark:bg-purple-950 rounded px-1 py-px">
                Festival
              </span>
            )}
            {what}
          </p>
        ) : (
          <p className={`${newBadge ? '' : styles.venueAsEvent} text-sm text-gray-600 dark:text-gray-400 truncate`}>
            {newBadge && <span className={styles.newInline}>{newBadge}</span>}
            <span className={`${styles.venueAsEvent} truncate`}>{concert.venue}</span>
          </p>
        )}
      </div>

      <div className={`${styles.where} min-w-0 text-sm leading-snug`}>
        {/* The city gives way first: the country code and the price stay whole. */}
        <p className="flex items-baseline gap-1.5 whitespace-nowrap">
          <span className="font-semibold truncate">{city}</span>
          {countryCode && (
            <abbr
              title={concert.countryObj?.name}
              className="flex-none no-underline text-xs font-bold text-gray-600 dark:text-gray-400 border border-gray-300 dark:border-gray-600 rounded px-1"
            >
              {countryCode}
            </abbr>
          )}
          {/* With a flight price the line below is full: the ticket's goes up here. */}
          {ticket && (!showDistance || real) && (
            <span className={`${styles.priceInline} flex-none text-gray-600 dark:text-gray-400`}>
              {!real && '· '}
              {ticket}
            </span>
          )}
        </p>
        <p className={`${styles.venue} text-gray-600 dark:text-gray-400 truncate`}>{concert.venue}</p>
        {showDistance && (
          <p className={`${styles.metaInline} text-gray-600 dark:text-gray-400 whitespace-nowrap`}>
            {/* Two parts: without room for both, only the second shows (.metaInline). */}
            <span>
              {length}
              {(flight || price) && ' ·'}
            </span>
            {(flight || price) && (
              <span className="truncate">
                {flight}
                {real ? <> <FlightPrice flight={real} /></> : flight && ticket && ' · '}
                {!real && ticket}
              </span>
            )}
          </p>
        )}
      </div>

      <div className={`${styles.price} text-sm text-gray-600 dark:text-gray-400`}>
        {showDistance && (
          <p>
            {length}
            {flight && ' · '}
            {flight}
          </p>
        )}
        {real ? (
          <p>
            <FlightPrice flight={real} icon />
            {ticket && <> · {ticket}</>}
          </p>
        ) : (
          price && <p>from {formatPrice(price)}</p>
        )}
      </div>

      <StatusButtons
        variant="row"
        status={concert.status}
        onChange={(next) => onSetStatus(concert, next)}
        concert={`${who}, ${city}, ${shortDate}`}
        className={styles.status}
      />
    </article>
  );
}
