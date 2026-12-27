/** One trip in a list, saved (#217) or suggested (#218). The whole card is a link. */
import type { ReactNode } from 'react';
import Link from 'next/link';
import DayStrip from '@/app/components/DayStrip';
import type { TripDays } from '@/lib/trips/rules';
import { about, listed, plural, plusTickets } from '@/lib/trips/view';
import VisaTag, { type VisaTagOf } from './VisaTag';

/** How many of its bands a trip names. */
const NAMED = 4;

export const LIST = 'mt-3 grid gap-4 md:grid-cols-2 xl:grid-cols-3';

interface Props extends TripDays {
  href: string;
  title: string;
  /** Under it. */
  about: string;
  busy: number[];
  cities: string[];
  who: string[];
  concerts: number;
  /** Null: nobody knows. */
  euros: number | null;
  /** So many tickets aren't in it. */
  unpriced?: number;
  news?: string[];
  /** The worst it takes at a border. Null: nobody knows their passport, or it has begun. */
  visa?: VisaTagOf | null;
  /** Next to the price. */
  children?: ReactNode;
}

export default function TripItem({ href, title, about: facts, out, back, busy, cities, who, concerts, euros, unpriced = 0, news = [], visa, children }: Props) {
  return (
    <li className="relative grid min-w-0 content-start gap-2.5 rounded-xl border border-gray-200 bg-white p-4 hover:border-gray-400 dark:border-gray-700 dark:bg-gray-800 dark:hover:border-gray-500">
      <div>
        <h3 className="break-words text-xl font-bold"><Link href={href} className="after:absolute after:inset-0 after:rounded-xl">{title}</Link></h3>
        <p className="text-sm text-gray-600 dark:text-gray-400">{facts}</p>
      </div>
      <DayStrip out={out} back={back} busy={busy} />
      <p className="break-words text-sm">
        {cities.length > 0 && <b className="font-semibold">{cities.join(' → ')}</b>}
        {who.length > 0 && <span className="block text-gray-700 dark:text-gray-300">{listed(who.length > NAMED ? [...who.slice(0, NAMED), `${who.length - NAMED} more`] : who)}</span>}
      </p>
      {visa && <p><VisaTag visa={visa} /></p>}
      {news.map((n) => <p key={n} className="text-sm text-red-700 dark:text-red-400">{n}</p>)}
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <p className="text-sm">{euros !== null && <><b className="text-lg tabular-nums">{about(euros)}{plusTickets(unpriced)}</b> · </>}{concerts ? plural(concerts, 'concert') : 'No concerts'}</p>
        {children}
      </div>
    </li>
  );
}
