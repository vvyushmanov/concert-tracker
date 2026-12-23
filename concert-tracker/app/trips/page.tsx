import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import DayStrip from '@/app/components/DayStrip';
import { dayCount } from '@/lib/trips/rules';
import { listTrips, type TripRow } from '@/lib/trips/saved';
import { about, daysText, listed, plural } from '@/lib/trips/view';
import WhatHappened from './WhatHappened';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'My trips' };

/** How many of its bands a trip names. */
const NAMED = 4;
const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';
const quiet = 'text-sm text-gray-600 dark:text-gray-400';

/** The trips a user has saved (#217). */
export default async function TripsPage() {
  const session = await auth();
  if (!session) redirect('/login?callbackUrl=/trips');
  const { coming, over } = await listTrips(parseInt(session.user.id));
  return (
    <div className="min-h-page bg-gray-50 pb-24 pt-6 text-gray-900 dark:bg-gray-900 dark:text-gray-100 sm:pt-8">
      <div className="page-column">
        <h1 className="text-4xl font-bold">My trips</h1>
        {coming.length > 0 ? (
          <ul aria-label="Trips to come" className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">{coming.map((t) => <TripItem key={t.id} trip={t} heading="h2" />)}</ul>
        ) : (
          <p className="mt-4 max-w-xl">
            {over.length > 0 ? 'No trip is planned.' : 'Nothing is saved yet.'} Open one of your <Link href="/" className={link}>concerts</Link>, press “Plan a trip”, and save the plan you like.
          </p>
        )}
        {over.length > 0 && (
          <>
            <h2 className="mt-8 text-2xl font-bold">Past trips</h2>
            <ul aria-label="Past trips" className="mt-3 grid gap-4 md:grid-cols-2 xl:grid-cols-3">{over.map((t) => <TripItem key={t.id} trip={t} heading="h3" />)}</ul>
          </>
        )}
      </div>
      <WhatHappened />
    </div>
  );
}

function TripItem({ trip: t, heading: Heading }: { trip: TripRow; heading: 'h2' | 'h3' }) {
  const who = t.now?.who ?? [];
  return (
    <li className="relative grid min-w-0 content-start gap-2.5 rounded-xl border border-gray-200 bg-white p-4 hover:border-gray-400 dark:border-gray-700 dark:bg-gray-800 dark:hover:border-gray-500">
      <div>
        <Heading className="break-words text-xl font-bold"><Link href={`/trips/${t.id}`} className="after:absolute after:inset-0 after:rounded-xl">{t.name}</Link></Heading>
        <p className={quiet}>{daysText(t, true)} · {plural(dayCount(t), 'day')}</p>
      </div>
      <DayStrip out={t.out} back={t.back} busy={t.busy} />
      <p className="break-words text-sm">
        {t.cities.length > 0 && <b className="font-semibold">{t.cities.join(' → ')}</b>}
        {who.length > 0 && <span className="block text-gray-700 dark:text-gray-300">{listed(who.length > NAMED ? [...who.slice(0, NAMED), `${who.length - NAMED} more`] : who)}</span>}
      </p>
      {t.now?.news.map((n) => <p key={n} className="text-sm text-red-700 dark:text-red-400">{n}</p>)}
      <p className="text-sm">{t.now && <><b className="text-lg tabular-nums">{about(t.now.euros)}</b> · </>}{t.concerts ? plural(t.concerts, 'concert') : 'No concerts'}</p>
    </li>
  );
}
