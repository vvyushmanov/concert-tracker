import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import FollowSearch from '@/app/artists/FollowSearch';
import SpotifyArtists from '@/app/artists/spotify/SpotifyArtists';
import LookingForConcerts from '@/app/components/LookingForConcerts';
import HomeCitySection from '@/app/settings/HomeCitySection';
import NotificationsTab from '@/app/settings/NotificationsTab';
import { lookingForSafely } from '@/lib/concertSearch/soon';
import { getHome } from '@/lib/homeCity';
import { newCountries } from '@/lib/newCountries';
import { onTheWay } from '@/lib/onTheWay';
import { prisma } from '@/lib/prisma';
import { beginning, countryChoices, fromFriend, getSetup, playingSoon } from '@/lib/setup';
import { getMore, stepsFor, type More } from '@/lib/setupMore';
import { isStep, type Step } from '@/lib/setupSteps';
import { getSpotifyState, listedUsers } from '@/lib/spotify/account';
import Countries from './Countries';
import GoogleCard from './GoogleCard';
import Passport from './Passport';
import PlayingSoon from './PlayingSoon';
import SetupFrame from './SetupFrame';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Welcome – Concert Tracker' };

type Query = string | string[];
type View = { content: React.ReactNode; filled: boolean };
interface Asked {
  userId: number;
  more: More;
  /** How the way to Google or Spotify ended, if they are back from there. */
  ended: string | null;
}

const VIEWS: Record<Step, (asked: Asked) => Promise<View>> = {
  async city({ userId }) {
    return { content: <HomeCitySection brief />, filled: (await getHome(userId)).home !== null };
  },
  async countries({ userId }) {
    const [choices, coming] = await Promise.all([countryChoices(userId), newCountries(userId)]);
    return { content: <Countries choices={choices} coming={coming.map((c) => c.name)} />, filled: choices.some((c) => c.chosen) };
  },
  async artists({ userId, ended }) {
    const { friend } = await beginning(userId);
    const [state, listed, theirs, most, coming, followed, search] = await Promise.all([
      getSpotifyState(userId), listedUsers(userId), friend ? fromFriend(userId, friend) : [], playingSoon(userId), newCountries(userId), prisma.userArtist.count({ where: { userId } }), lookingForSafely(userId),
    ]);
    const connected = state.account !== null && state.account.trouble !== 'ended';
    // Whoever had it connected is on Spotify's list, too
    const letsIn = listed.has(userId) || state.account !== null;
    const soon = most.filter((a) => !theirs.some((t) => t.id === a.id));
    return {
      content: (
        <div className="space-y-6">
          {(connected || (state.available && letsIn)) && (
            <SpotifyArtists setup ended={ended} available={state.available} connected={connected} lacks={state.account?.lacks ?? false} hasPlays={state.plays !== null} />
          )}
          {friend && <PlayingSoon artists={theirs} title={`Whom ${friend.username} wants to see`} about="From the concerts they have marked. Press the ones you like, too." />}
          {coming.length > 0 && <p className="text-sm">{onTheWay(coming.map((c) => c.name))} You can choose your artists already.</p>}
          <section aria-labelledby="by-name" className="rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
            <h2 id="by-name" className="text-lg font-semibold">Search by name</h2>
            <p className="mb-4 mt-1 text-sm text-gray-600 dark:text-gray-400">Whoever you like to hear, of any kind of music.</p>
            <FollowSearch />
          </section>
          <PlayingSoon artists={soon} title="On stage in your countries" about="Mostly metal and rock: those with the most concerts ahead. Press the ones you like." />
          <p role="status" className="text-sm text-gray-600 dark:text-gray-400">{followed === 0 ? 'You follow nobody yet.' : `You follow ${followed.toLocaleString('en-US')} ${followed === 1 ? 'artist' : 'artists'}.`}</p>
          <LookingForConcerts search={search} />
        </div>
      ),
      filled: followed > 0,
    };
  },
  async news() {
    return { content: <NotificationsTab brief />, filled: true };
  },
  async more({ more, ended }) {
    return {
      content: (
        <div className="space-y-6">
          {(more.google || ended === 'connected') && <GoogleCard offer={more.google} ended={ended} />}
          {more.passport && <Passport {...more.passport} />}
        </div>
      ),
      filled: true,
    };
  },
};

async function Welcome({ userId, username }: { userId: number; username: string }) {
  const { first, friend } = await beginning(userId);
  if (!first) return <p>Everything is as you have set it. Change what you like, or skip it.</p>;
  return (
    <>
      <p>Welcome, {username}! A few short questions. Skip what you like: all of it is in the settings, too.</p>
      {friend && (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          You and {friend.username} are friends here: {friend.hides ? 'they see the concerts you mark' : 'you see the concerts each other marks'}. You can hide yours in the settings, under Privacy.
        </p>
      )}
    </>
  );
}

/** A new user's first minutes (#198): a few questions, each of which can be skipped. And once more, whenever they like (#359). */
export default async function WelcomePage({ searchParams }: { searchParams: Promise<{ step?: Query; spotify?: Query; google?: Query }> }) {
  const session = await auth();
  if (!session) redirect('/login');
  const userId = parseInt(session.user.id);
  const [at, query, more] = await Promise.all([getSetup(userId), searchParams, getMore(userId)]);
  if (at === null) redirect('/');
  const step = isStep(query.step) ? query.step : at;
  const said = step === 'more' ? query.google : query.spotify;
  const ended = typeof said === 'string' ? said : null;
  const steps = await stepsFor(userId, step, more);
  if (step === 'more' && !steps.includes(step)) {
    if (ended !== 'connected') redirect('/welcome?step=news'); // nothing is left of it
    steps.push(step);
  }
  const { content, filled } = await VIEWS[step]({ userId, more, ended });
  return <SetupFrame step={step} steps={steps} welcome={<Welcome userId={userId} username={session.user.username} />} filled={filled}>{content}</SetupFrame>;
}
