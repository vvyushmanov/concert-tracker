'use client';

/** Weeks worth a trip that the app has found (#218): in the order the user wants, and without those they don't. */
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { dayCount } from '@/lib/trips/rules';
import type { GoodWeek } from '@/lib/trips/suggestions';
import { daysText, plural } from '@/lib/trips/view';
import { send } from './send';
import TripItem, { LIST } from './TripItem';
import { useList } from './WhatHappened';

/** So many at first: two rows on a computer. */
const FIRST = 6;
const ORDERS = {
  best: { name: 'the best concerts for the money', by: () => 0 }, // as they come
  cheap: { name: 'the cheapest', by: (a: GoodWeek, b: GoodWeek) => a.euros - b.euros },
  soon: { name: 'the soonest', by: (a: GoodWeek, b: GoodWeek) => a.out - b.out },
};
type Order = keyof typeof ORDERS;
const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';

export default function GoodWeeks({ weeks }: { weeks: GoodWeek[] }) {
  const { say, refresh } = useList();
  // In the address, so Back from a plan leads to the same list
  const query = useSearchParams();
  const [order, setOrder] = useState<Order>(() => (Object.keys(ORDERS).includes(query.get('first') ?? '') ? (query.get('first') as Order) : 'best'));
  const [all, setAll] = useState(() => query.get('weeks') === 'all');
  /** Turned down on this page: gone at once, whatever the server's list says meanwhile. */
  const [gone, setGone] = useState<string[]>([]);
  const title = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const remember = (order: Order, all: boolean) => {
    const url = new URLSearchParams([...(order !== 'best' ? [['first', order]] : []), ...(all ? [['weeks', 'all']] : [])]).toString();
    window.history.replaceState(null, '', url ? `/trips?${url}` : '/trips');
  };
  /** "Show more" is gone then: on to the first card it brought. */
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (more) list.current?.querySelectorAll('a')[FIRST]?.focus();
  }, [more]);

  const turnDown = async (week: GoodWeek) => {
    const back = () => setGone((g) => g.filter((href) => href !== week.href));
    setGone((g) => [...g, week.href]);
    title.current?.focus(); // the button is gone
    const answer = await send('/weeks', 'POST', { back: week.back, known: week.known });
    if (!answer?.ok) {
      back();
      return say({ text: 'That is not saved. Try again in a moment.' });
    }
    const undo = {
      button: 'Undo',
      onPress: async () => {
        if (!(await send(`/weeks?id=${answer.body.id}`, 'DELETE'))?.ok) return say({ text: 'The week is not back yet. Try again in a moment.', ...undo });
        back();
        say(null);
        refresh();
      },
    };
    say({ text: `${daysText(week)} won’t be suggested again, unless a new concert is added`, ...undo });
    refresh(); // another week may have been waiting for these days
  };

  const found = weeks.filter((w) => !gone.includes(w.href)).sort(ORDERS[order].by);
  const shown = all ? found : found.slice(0, FIRST);
  return (
    <>
      <div className="mt-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <h2 id="weeks" ref={title} tabIndex={-1} className="text-2xl font-bold outline-none">Good weeks for a trip</h2>
        {found.length > 1 && (
          <label className="flex min-w-0 items-center gap-2 text-sm">
            <span className="flex-none text-gray-600 dark:text-gray-400">First</span>
            <select
              value={order}
              onChange={(e) => {
                setOrder(e.target.value as Order);
                remember(e.target.value as Order, all);
              }}
              className="min-h-[44px] min-w-0 rounded-lg border border-gray-300 bg-white px-3 dark:border-gray-600 dark:bg-gray-800"
            >
              {Object.entries(ORDERS).map(([key, { name }]) => <option key={key} value={key}>{name}</option>)}
            </select>
          </label>
        )}
      </div>
      {found.length > 0 ? (
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">Found among your concerts, from two months ahead, on days without a saved trip.</p>
      ) : (
        <p className="mt-2 max-w-xl">
          There is none yet, from two months ahead and on days without a saved trip. It takes concerts of two of your artists that fit into one trip, or one of a favorite.
          More <Link href="/artists" className={link}>artists</Link> and <Link href="/settings?tab=countries" className={link}>countries</Link> help.
        </p>
      )}
      <ul ref={list} aria-labelledby="weeks" className={LIST}>
        {shown.map((w) => (
          <TripItem key={w.href} {...w} title={daysText(w, true)} about={plural(dayCount(w), 'day')} concerts={w.who.length}>
            <button type="button" onClick={() => turnDown(w)} aria-label={`Not interested in ${daysText(w)}`} className="relative -mx-2 min-h-[44px] rounded-lg px-2 text-sm font-medium text-gray-700 underline underline-offset-2 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white">
              Not interested
            </button>
          </TripItem>
        ))}
      </ul>
      {found.length > shown.length && (
        <button
          type="button"
          onClick={() => {
            setAll(true);
            setMore(true);
            remember(order, true);
          }}
          className="mt-4 min-h-[44px] rounded-lg border border-gray-300 bg-white px-5 text-sm font-medium hover:border-gray-400 dark:border-gray-600 dark:bg-gray-800 dark:hover:border-gray-500"
        >
          Show {found.length - shown.length} more
        </button>
      )}
    </>
  );
}
