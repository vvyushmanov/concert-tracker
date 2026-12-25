'use client';

import { useEffect, useRef, useState } from 'react';
import { concertDayKey } from '@/lib/concertDates';
import { askKey, type Ask, type Connection } from '@/lib/trips/timetable';

/** Somebody who tries out other days or concerts isn't asking about each of them. */
const SETTLED_MS = 500;

/**
 * The trains and buses of these rides (#222): undefined while they are asked for, null when nobody knows. One
 * after the other: the server asks so, too, and what the user saves in the meantime needs a connection.
 */
export function useRideTimes(asks: Ask[]): (ask: Ask) => Connection[] | null | undefined {
  const [times, setTimes] = useState<Record<string, Connection[] | null>>({});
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

async function get({ from, to, day, part }: Ask, signal: AbortSignal): Promise<Connection[] | null> {
  try {
    const res = await fetch(`/api/trips/rides?${new URLSearchParams({ from: String(from), to: String(to), day: concertDayKey(day), part })}`, { signal });
    return res.ok ? (await res.json()).connections : null;
  } catch {
    return null;
  }
}
