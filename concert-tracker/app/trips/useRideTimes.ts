'use client';

import { useEffect, useRef, useState } from 'react';
import { concertDayKey, parseDayKey } from '@/lib/concertDates';
import { askKey, type Ask, type Known } from '@/lib/trips/timetable';

/** Somebody who tries out other days or concerts isn't asking about each of them. */
const SETTLED_MS = 500;

/**
 * The trains and buses of these rides (#222): undefined while they are asked for. One
 * after the other: the server asks so, too, and what the user saves in the meantime needs a connection.
 */
export function useRideTimes(asks: Ask[]): (ask: Ask) => Known | undefined {
  const [times, setTimes] = useState<Record<string, Known>>({});
  const asked = useRef(new Set<string>());
  const wanted = JSON.stringify(asks);

  useEffect(() => {
    const gone = new AbortController();
    const timer = setTimeout(async () => {
      for (const ask of JSON.parse(wanted) as Ask[]) {
        const key = askKey(ask);
        if (asked.current.has(key)) continue;
        const found = await get(ask, gone.signal);
        if (gone.signal.aborted) return;
        asked.current.add(key);
        setTimes((now) => ({ ...now, [key]: found }));
      }
    }, SETTLED_MS);
    return () => { clearTimeout(timer); gone.abort(); };
  }, [wanted]);

  return (ask) => times[askKey(ask)];
}

async function get({ from, to, day, part }: Ask, signal: AbortSignal): Promise<Known> {
  try {
    const res = await fetch(`/api/trips/rides?${new URLSearchParams({ from: String(from), to: String(to), day: concertDayKey(day), part })}`, { signal });
    if (res.ok) {
      const { connections, similar } = await res.json();
      return similar ? { times: similar.connections, like: parseDayKey(similar.day) } : { times: connections, like: null };
    }
  } catch { /* nobody knows */ }
  return { times: null, like: null };
}
