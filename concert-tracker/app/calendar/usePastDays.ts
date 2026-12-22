'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DAY_SECONDS } from '@/lib/concertDates';

/** What is known of the days that are over in the open month. */
export type PastDays = 'loading' | 'failed' | 'ready';

/**
 * The page comes with the concerts from today on. Those of the days before are loaded here,
 * a month at a time when it is opened (#140), and kept: going back and forth asks once.
 *
 * `from` and `to` are the first and the last day the open month shows. `today` is the day the
 * server made the page: what wasn't over then came with it. A month that couldn't be loaded
 * is asked for again when it is opened again, and by `retry`.
 *
 * `lists` has one array for every loaded month, the same one on every render (lib/savedMarks.ts
 * goes by it). They have concerts in common, with each other and with the page's.
 */
export function usePastDays<T>(from: number, to: number, today: number): { state: PastDays; lists: T[][]; retry: () => void } {
  const [months, setMonths] = useState<ReadonlyMap<string, T[] | 'loading' | 'failed'>>(new Map());
  const asked = useRef(new Set<string>());
  // A page made anew on a later day comes with less, so the month has to bring more.
  const key = `${from} ${today}`;
  const needed = from < today;

  const load = useCallback(async () => {
    if (!needed || asked.current.has(key)) return;
    asked.current.add(key);
    const set = (month: T[] | 'loading' | 'failed') => setMonths((now) => new Map(now).set(key, month));
    set('loading');
    try {
      const response = await fetch(`/api/concerts/past?from=${from}&before=${Math.min(to + DAY_SECONDS, today)}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      set((await response.json()).concerts);
    } catch (err) {
      console.error('Failed to load past concerts:', err);
      asked.current.delete(key);
      set('failed');
    }
  }, [key, needed, from, to, today]);

  useEffect(() => {
    load();
  }, [load]);

  const lists = useMemo(() => Array.from(months.values()).filter((m): m is T[] => Array.isArray(m)), [months]);
  const month = months.get(key) ?? 'loading';
  return { state: !needed || Array.isArray(month) ? 'ready' : month, lists, retry: load };
}
