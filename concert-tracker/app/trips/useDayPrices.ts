'use client';

import { useEffect, useState } from 'react';
import { concertDayKey, DAY_SECONDS as DAY } from '@/lib/concertDates';
import type { MonthOfPrices } from '@/lib/flights/dayPrices';
import { AROUND, type OpenFlight } from '@/lib/trips/cheaperDays';

/** Somebody who tries out other days or concerts isn't asking about each of them. */
const SETTLED_MS = 1_000;

/** `asked`: the day it was asked for. */
type Month = MonthOfPrices & { route: string; asked: number };
const routeOf = ({ from, to }: OpenFlight): string => `${from}-${to}`;
const legOf = (f: OpenFlight): string => `${routeOf(f)}-${concertDayKey(f.day)}`;

/** The prices of the days around each of these flights: undefined while they are asked for, null when there are none. */
export function useDayPrices(flights: OpenFlight[]): (flight: OpenFlight) => MonthOfPrices | null | undefined {
  const [months, setMonths] = useState<Month[]>([]);
  const [none, setNone] = useState<string[]>([]);
  // A month has the days around many a day. At its ends it has fewer: nothing is sold before or after
  const monthOf = (f: OpenFlight) => months.find((m) => m.route === routeOf(f) && m.first <= f.day && f.day <= m.last && (m.asked === f.day || (m.first <= f.day - AROUND * DAY && f.day + AROUND * DAY <= m.last)));
  const wanted = JSON.stringify(flights.filter((f) => !monthOf(f) && !none.includes(legOf(f))));

  useEffect(() => {
    const list = JSON.parse(wanted) as OpenFlight[];
    if (list.length === 0) return;
    const gone = new AbortController();
    const timer = setTimeout(async () => {
      const found = await Promise.all(list.map((f) => get(f, gone.signal)));
      if (gone.signal.aborted) return;
      setMonths((now) => [...now, ...list.flatMap((f, i) => (found[i] ? [{ ...found[i], route: routeOf(f), asked: f.day }] : []))]);
      setNone((now) => [...now, ...list.filter((_, i) => !found[i]).map(legOf)]);
    }, SETTLED_MS);
    return () => { clearTimeout(timer); gone.abort(); };
  }, [wanted]);

  return (f) => monthOf(f) ?? (none.includes(legOf(f)) ? null : undefined);
}

async function get(flight: OpenFlight, signal: AbortSignal): Promise<MonthOfPrices | null> {
  try {
    const res = await fetch(`/api/trips/flights/days?${new URLSearchParams({ leg: legOf(flight) })}`, { signal });
    if (res.ok) {
      const answer = await res.json();
      return 'why' in answer ? null : answer;
    }
  } catch { /* nobody knows */ }
  return null;
}
