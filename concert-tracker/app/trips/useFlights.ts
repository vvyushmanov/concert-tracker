'use client';

import { useEffect, useRef, useState } from 'react';
import type { WhyNot } from '@/lib/flights/onSale';
import { inTurns } from '@/lib/inTurns';
import type { FlightOffer } from '@/lib/trips/tickets';

export type Found = { offers: FlightOffer[] } | { why: WhyNot };
/** A browser has six connections at most, and the page needs some, too. */
export const AT_ONCE = 4;

/** What is on sale for each of these searches ("LIS-VIE-2027-02-06,VIE-LIS-2027-02-14"): undefined until there is an answer. */
export function useFlights(searches: string[]): { of: (search: string) => Found | undefined; retry: () => void } {
  const [found, setFound] = useState<Record<string, Found>>({});
  /** The same: another airport more doesn't ask for the others again. */
  const known = useRef<Record<string, Found>>({});
  const [tries, setTries] = useState(0);
  const wanted = searches.join('|');

  useEffect(() => {
    const gone = new AbortController();
    const list = wanted.split('|').filter((s) => s && !known.current[s]);
    void inTurns(list, AT_ONCE, async (search) => {
      const answer = await get(search, gone.signal);
      if (gone.signal.aborted) return;
      known.current = { ...known.current, [search]: answer };
      setFound(known.current);
    }, gone.signal);
    return () => gone.abort();
  }, [wanted, tries]);

  return {
    of: (search) => found[search],
    retry: () => {
      known.current = Object.fromEntries(Object.entries(known.current).filter(([, f]) => !('why' in f && f.why === 'failed')));
      setFound(known.current);
      setTries((n) => n + 1);
    },
  };
}

async function get(legs: string, signal: AbortSignal): Promise<Found> {
  try {
    const res = await fetch(`/api/trips/flights?${new URLSearchParams({ legs })}`, { signal });
    if (res.ok) return await res.json();
  } catch { /* the same */ }
  return { why: 'failed' };
}
