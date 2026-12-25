import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { lookingForSafely } from '@/lib/concertSearch/soon';
import { getRelevantConcerts } from '@/lib/concerts';
import { getCountryNames } from '@/lib/storedCountryNames';
import { shortPlace } from '@/lib/distance';
import { getHints } from '@/lib/hints';
import { getNews } from '@/lib/news';
import { getSetup } from '@/lib/setup';
import { getDigest } from '@/lib/newsDigest';
import { flightsFor } from '@/lib/flights/read';
import { toPageConcert } from '@/lib/pageConcert';
import { tourKey } from '@/lib/tours';
import { newCountries } from '@/lib/newCountries';
import { onTheWay } from '@/lib/onTheWay';
import { getVisit } from '@/lib/visits';
import LookingForConcerts from './components/LookingForConcerts';
import NothingYet from './components/NothingYet';
import ConcertGrid from './ConcertGrid';
import HintStrip from './HintStrip';
import SharedConcertDrawer from './SharedConcertDrawer';
import ViewSwitch from './ViewSwitch';
import VisitReport from './VisitReport';
import { followedArtistOptions } from '@/lib/concertList';
import { isUpcoming, serverToday } from '@/lib/concertDates';

export const dynamic = 'force-dynamic';

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await auth();
  
  // Require authentication
  if (!session) {
    return (
      <div className="min-h-page p-8 bg-gray-50 dark:bg-gray-900">
        <div className="max-w-7xl mx-auto">
          <div className="text-center py-16">
            <h1 className="text-3xl font-bold mb-4">Please Log In</h1>
            <p className="text-gray-600 dark:text-gray-400">
              You need to be logged in to view your concerts.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const userId = parseInt(session.user.id);

  const params = await searchParams;
  // A new user (#198). A link to one concert still opens it.
  if (Object.keys(params).length === 0 && (await getSetup(userId))) redirect('/welcome');

  // The concerts of a notification. One that is gone, or somebody else's: the usual page, under its own address.
  const newsId = Number(params.news);
  const digest = Number.isInteger(newsId) && newsId > 0 ? await getDigest(userId, newsId) : null;
  if (params.news !== undefined && !digest) {
    const rest = new URLSearchParams(Object.entries(params).flatMap(([key, v]) => (key === 'news' ? [] : [v ?? []].flat().map((one) => [key, one]))));
    redirect(rest.size ? `/?${rest}` : '/');
  }

  // Personalized read: global concerts filtered by the user's followed artists
  // and active countries (see lib/concerts.ts). Reflects preference changes
  // instantly — no re-scan required.
  // The visit first: a concert added while the list loads stays new next time.
  // eslint-disable-next-line react-hooks/purity -- a server component: it renders once for each request
  const visit = await getVisit(userId, Math.floor(Date.now() / 1000));
  // Who is looked for before what is there: one that is found in between is said to be on its way, not to have none
  const search = digest ? null : await lookingForSafely(userId);
  const [{ concerts: relevant, followedArtistIds, hasFavorites, home }, hints] = await Promise.all([
    getRelevantConcerts(userId),
    // A list from a notification stays about that. And the page is there without the hints, too.
    digest ? [] : getHints(userId).catch((e) => (console.error('[hints]', e), [])),
  ]);
  const coming = relevant.length === 0 && !digest ? (await newCountries(userId)).map((c) => c.name) : [];
  // Nothing ahead is no reason to hide what was: the list has the past concerts, too.
  const past = coming.length > 0 && followedArtistIds.length > 0 && (await getRelevantConcerts(userId, { upcomingOnly: false, take: 1 })).concerts.length > 0;
  const [news, flights, countryNames] = await Promise.all([
    getNews(userId, relevant, visit.seenUntil),
    flightsFor(home.departures, relevant),
    getCountryNames(),
  ]);
  const concerts = relevant.map((c) => toPageConcert(c, home, flights.get(c.id)?.flight, news.get(c.id)));
  const today = serverToday();

  // Counts by the server's day: the list itself trims to the viewer's day.
  const announced = digest && new Set(digest.concertIds);
  const upcoming = concerts.filter((c) => isUpcoming(c, today) && (announced?.has(c.id) ?? true));
  const stats = {
    total: upcoming.length,
    tours: new Set(upcoming.map(tourKey)).size,
    artists: followedArtistOptions(upcoming).length,
    countries: new Set(upcoming.map((c) => c.countryObj?.code).filter(Boolean)).size,
  };
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <div className="min-h-page bg-gray-50 dark:bg-gray-900">
      <div className="max-w-[1240px] mx-auto px-4 sm:px-8 pb-8">
        <div className="flex items-center gap-4 pt-3 sm:pt-6 pb-2.5 sm:pb-3.5">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 mr-auto min-w-0">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">Concerts</h1>
            {/* On a phone the switch takes its place. */}
            <p className="max-sm:sr-only text-base text-gray-600 dark:text-gray-400">
              {plural(stats.total, 'upcoming show', 'upcoming shows')} · {plural(stats.tours, 'tour or event', 'tours and events')}
              <span className="max-lg:hidden">
                {' '}· {stats.artists} of your artists · {plural(stats.countries, 'country', 'countries')}
              </span>
            </p>
          </div>
          {upcoming.length > 0 && <ViewSwitch />}
        </div>

        <HintStrip hints={hints.filter((h) => h.isNew).map(({ artistId, name }) => ({ artistId, name }))} />
        <LookingForConcerts search={search} className="mb-4" />
        {relevant.length === 0 && (followedArtistIds.length === 0 || (coming.length > 0 && !past)) ? (
          <>
            <NothingYet followed={followedArtistIds.length} coming={coming} />
            <SharedConcertDrawer serverToday={today} />
            <VisitReport visit={visit} />
          </>
        ) : (
          <>
            {past && <p className="mb-4">{onTheWay(coming)}</p>}
            <ConcertGrid
              key={digest?.id ?? 'all'}
              digest={digest}
              initialConcerts={concerts}
              serverToday={today}
              homeCity={home.home ? shortPlace(home.home) : null}
              hasFavorites={hasFavorites}
              nearHours={home.nearHours}
              countryNames={countryNames}
              visit={visit}
            />
          </>
        )}
      </div>
    </div>
  );
}
