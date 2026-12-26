'use client';

/** On a concert's page and in its panel: what else of the user's list fits into a trip there (#216), and the way to plan it. */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Luggage } from 'lucide-react';
import { isEveningOut } from '@/lib/trips/rides';
import type { TripTeaser } from '@/lib/trips/teaser';
import { about, daysText, plural, plusTickets } from '@/lib/trips/view';
import VisaTag from '../trips/VisaTag';
import DayStrip from './DayStrip';

/** How many of the other concerts are named. */
const NAMED = 3;
const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';

interface TripCardProps {
  concert: { id: number; dateStart: number; distanceKm: number | null; homeCity: string | null };
  /** The viewer's day. */
  today: number;
  heading: 'h2' | 'h3';
  headingClass: string;
  className?: string;
}

/** `key`: the concert's id. */
export default function TripCard({ concert, today, heading: Heading, headingClass, className }: TripCardProps) {
  const { id, dateStart, distanceKm, homeCity } = concert;
  const [trip, setTrip] = useState<TripTeaser | null>(null);
  const [failed, setFailed] = useState(false);
  // Nothing to say of one that has begun, is next to home, or is nobody knows where
  const away = dateStart > today && (homeCity === null || (distanceKm !== null && !isEveningOut(distanceKm)));
  const ask = away && homeCity !== null;

  useEffect(() => {
    if (!ask) return;
    const controller = new AbortController();
    fetch(`/api/concerts/${id}/trip`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setTrip)
      .catch(() => !controller.signal.aborted && setFailed(true));
    return () => controller.abort();
  }, [id, ask]);

  if (!away || failed || (trip?.problem && !trip.why && trip.problem !== 'home')) return null;

  let content;
  if (!ask || trip?.problem === 'home') {
    content = (
      <p className="text-sm">
        <Link href="/settings" className={link}>Set your home city</Link> to see what a trip there takes and which of your other concerts fit in.
      </p>
    );
  } else if (!trip) {
    // As tall as what comes, so the tickets below stay where they are
    content = <div role="status" aria-label="Looking for concerts nearby" className="h-[11.5rem] max-w-xl animate-pulse rounded-lg bg-gray-100 dark:bg-gray-700/50 motion-reduce:animate-none" />;
  } else if (trip.problem) {
    content = (
      <p className="text-sm">
        {trip.why}.{trip.problem === 'unfit' && <> <Link href="/settings#trips" className={link}>Your limits</Link></>}
      </p>
    );
  } else {
    const { others } = trip;
    const more = others.length - NAMED;
    content = (
      <div className="grid min-h-[11.5rem] max-w-xl content-start gap-3">
        <p className="text-sm">
          {others.length > 0 ? (
            <>
              {plural(others.length, 'more of your concerts fits', 'more of your concerts fit')} into {daysText(trip)}: {others.slice(0, NAMED).map((o) => `${o.who} in ${o.city}`).join(', ')}
              {more > 0 && ` and ${more} more`}.
            </>
          ) : (
            `No other band of yours fits into ${daysText(trip)}. You can still plan the trip around this one.`
          )}
        </p>
        <DayStrip {...trip} />
        {trip.missed && <p className="text-sm text-red-700 dark:text-red-400">{trip.missed}</p>}
        {trip.visas.map((v) => (
          <p key={v.name} className="text-sm"><b className="font-semibold">{v.name}</b> <VisaTag visa={v} /><span className="block text-gray-600 dark:text-gray-400">{v.text}.</span></p>
        ))}
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <b className="text-base tabular-nums">{about(trip.euros)}{plusTickets(trip.unpriced)}</b>
          <span className="text-gray-600 dark:text-gray-400">{trip.unpriced > 0 ? 'travel, housing and the tickets with a known price' : 'travel, housing and tickets'}, for one person</span>
        </p>
        <Link href={trip.href} className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-blue-700 px-6 text-sm font-medium text-white hover:bg-blue-800 sm:justify-self-start">
          <Luggage aria-hidden="true" className="h-4 w-4 flex-none" />
          Plan a trip
        </Link>
      </div>
    );
  }
  return (
    <section aria-labelledby="trip-title" className={className}>
      <Heading id="trip-title" className={headingClass}>Make it a trip</Heading>
      {content}
    </section>
  );
}
