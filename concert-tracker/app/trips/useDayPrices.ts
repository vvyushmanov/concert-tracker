'use client';

import { useEffect, useState } from 'react';
import { concertDayKey, DAY_SECONDS as DAY } from '@/lib/concertDates';
import type { MonthOfPrices } from '@/lib/flights/dayPrices';
import { inTurns } from '@/lib/inTurns';
import { AROUND, type OpenFlight } from '@/lib/trips/cheaperDays';
import { AT_ONCE } from './useFlights';

/** Somebody who tries out other days or concerts isn't asking about each of them. */
const SETTLED_MS = 1_000;

/** `asked`: the day it was asked for. */
type Month = MonthOfPrices & { route: string; asked: number };
const routeOf = ({ from, to }: OpenFlight): string => `${from}-${to}`;
const legOf = (f: OpenFlight): string => `${routeOf(f)}-${concertDayKey(f.day)}`;

type Found = MonthOfPrices | null | 'failed';

/** The prices of the days around each of these flights: undefined while they are asked for, null when there are none, 'failed' when the app or the source didn't answer. */
export function useDayPrices(flights: OpenFlight[]): { of: (flight: OpenFlight) => Found | undefined; retry: () => void } {
  const [months, setMonths] = useState<Month[]>([]);
  const [none, setNone] = useState<{ leg: string; why: null | 'failed' }[]>([]);
  const noneOf = (f: OpenFlight) => none.find((n) => n.leg === legOf(f));
  // A month has the days around many a day. At its ends it has fewer: nothing is sold before or after
  const monthOf = (f: OpenFlight) => months.find((m) => m.route === routeOf(f) && m.first <= f.day && f.day <= m.last && (m.asked === f.day || (m.first <= f.day - AROUND * DAY && f.day + AROUND * DAY <= m.last)));
  const wanted = JSON.stringify(flights.filter((f) => !monthOf(f) && !noneOf(f)));

  useEffect(() => {
    const list = JSON.parse(wanted) as OpenFlight[];
    if (list.length === 0) return;
    const gone = new AbortController();
    const timer = setTimeout(async () => {
      const found: Found[] = [];
      await inTurns(list, AT_ONCE, async (f, i) => { found[i] = await get(f, gone.signal); }, gone.signal);
      if (gone.signal.aborted) return;
      setMonths((now) => [...now, ...list.flatMap((f, i) => {
        const month = found[i];
        return month && month !== 'failed' ? [{ ...month, route: routeOf(f), asked: f.day }] : [];
      })]);
      setNone((now) => [...now, ...list.flatMap((f, i) => {
        const why = found[i];
        return why === null || why === 'failed' ? [{ leg: legOf(f), why }] : [];
      })]);
    }, SETTLED_MS);
    return () => { clearTimeout(timer); gone.abort(); };
  }, [wanted]);

  return { of: (f) => monthOf(f) ?? noneOf(f)?.why, retry: () => setNone((now) => now.filter((n) => n.why !== 'failed')) };
}

async function get(flight: OpenFlight, signal: AbortSignal): Promise<Found> {
  try {
    const res = await fetch(`/api/trips/flights/days?${new URLSearchParams({ leg: legOf(flight) })}`, { signal });
    if (res.ok) {
      const answer = await res.json();
      if (!('why' in answer)) return answer;
      if (answer.why !== 'failed') return null;
    }
  } catch { /* the same */ }
  return 'failed';
}
