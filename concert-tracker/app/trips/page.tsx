import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { friendTrips, type FriendTrip } from '@/lib/trips/friends';
import { dayCount, daysOf } from '@/lib/trips/rules';
import { listTrips, type TripRow } from '@/lib/trips/saved';
import { getGoodWeeks } from '@/lib/trips/suggestions';
import { citiesOf, daysText, plural } from '@/lib/trips/view';
import { getVisas } from '@/lib/trips/visaSettings';
import GoodWeeks from './GoodWeeks';
import TripItem, { LIST } from './TripItem';
import WhatHappened from './WhatHappened';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Trips' };

const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';
const heading = 'mt-8 text-2xl font-bold';

/** The trips a user has saved (#217), those their friends show (#221), and weeks that are good for another one (#218). `?visa=none`: only those that take no new visa (#219). */
export default async function TripsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await auth();
  if (!session) redirect('/login?callbackUrl=/trips');
  const userId = parseInt(session.user.id);
  const visas = await getVisas(userId);
  const passport = visas !== null && visas !== 'lost';
  const easy = passport && (await searchParams).visa === 'none';
  const [{ coming, over }, weeks, friends] = await Promise.all([listTrips(userId), getGoodWeeks(userId, undefined, easy), friendTrips(userId)]);
  return (
    <div className="min-h-page bg-gray-50 pb-24 pt-6 text-gray-900 dark:bg-gray-900 dark:text-gray-100 sm:pt-8">
      <div className="page-column">
        <WhatHappened>
          <h1 className="text-4xl font-bold">Trips</h1>
          <h2 className="mt-4 text-2xl font-bold">My trips</h2>
          {coming.length > 0 ? (
            <ul aria-label="Trips to come" className={LIST}>{coming.map((t) => <Saved key={t.id} trip={t} />)}</ul>
          ) : (
            <p className="mt-2 max-w-xl">
              {over.length > 0 ? 'No trip is planned.' : 'Nothing is saved yet.'} Open one of your <Link href="/" className={link}>concerts</Link> and press “Plan a trip”{weeks && weeks.length > 0 && ', or start from a good week below'}.
            </p>
          )}
          {friends.length > 0 && (
            <>
              <h2 className={heading}>Friends’ trips</h2>
              <ul aria-label="Friends’ trips" className={LIST}>{friends.map((t) => <Theirs key={t.id} trip={t} />)}</ul>
            </>
          )}
          {weeks ? <GoodWeeks weeks={weeks} easy={passport ? easy : null} /> : (
            <>
              <h2 className={heading}>Good weeks for a trip</h2>
              <p className="mt-2 max-w-xl"><Link href="/settings" className={link}>Set your home city</Link>, and the app finds the weeks in which several of your concerts fit into one trip.</p>
            </>
          )}
          {over.length > 0 && (
            <>
              <h2 className={heading}>Past trips</h2>
              <ul aria-label="Past trips" className={LIST}>{over.map((t) => <Saved key={t.id} trip={t} />)}</ul>
            </>
          )}
        </WhatHappened>
      </div>
    </div>
  );
}

const Saved = ({ trip: t }: { trip: TripRow }) => (
  <TripItem
    href={`/trips/${t.id}`} title={t.name} about={`${daysText(t, true)} · ${plural(dayCount(t), 'day')}`} out={t.out} back={t.back} busy={t.busy}
    cities={t.cities} who={t.now?.who ?? []} concerts={t.concerts} euros={t.now?.euros ?? null} unpriced={t.now?.unpriced} news={t.now?.news} visa={t.now?.visa}
  />
);

const Theirs = ({ trip: t }: { trip: FriendTrip }) => (
  <TripItem
    href={`/trips/shared/${t.id}`} title={t.title} about={`${t.friend} · ${daysText(t, true)} · ${plural(dayCount(t), 'day')}`} out={t.out} back={t.back} busy={t.concerts.flatMap(daysOf)}
    cities={citiesOf(t.concerts)} who={t.concerts.map((c) => c.who)} concerts={t.concerts.length} euros={null}
  >
    {t.mine !== null && <p className="text-sm font-medium">You are in</p>}
  </TripItem>
);
