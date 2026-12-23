import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import FollowSearch from '@/app/artists/FollowSearch';
import SpotifyArtists from '@/app/artists/spotify/SpotifyArtists';
import HomeCitySection from '@/app/settings/HomeCitySection';
import NotificationsTab from '@/app/settings/NotificationsTab';
import { getHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { countryChoices, getSetup, playingSoon } from '@/lib/setup';
import { isStep, type Step } from '@/lib/setupSteps';
import { getSpotifyState } from '@/lib/spotify/account';
import Countries from './Countries';
import PlayingSoon from './PlayingSoon';
import SetupFrame from './SetupFrame';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Welcome – Concert Tracker' };

type Query = string | string[];
type View = { content: React.ReactNode; filled: boolean };

const VIEWS: Record<Step, (userId: number, spotify?: Query) => Promise<View>> = {
  async city(userId) {
    return { content: <HomeCitySection brief />, filled: (await getHome(userId)).home !== null };
  },
  async countries(userId) {
    const choices = await countryChoices(userId);
    return { content: <Countries choices={choices} />, filled: choices.some((c) => c.chosen) };
  },
  async artists(userId, spotify) {
    const [state, soon, followed] = await Promise.all([getSpotifyState(userId), playingSoon(userId), prisma.userArtist.count({ where: { userId } })]);
    const connected = state.account !== null && state.account.trouble !== 'ended';
    return {
      content: (
        <div className="space-y-6">
          {(state.available || connected) && (
            <SpotifyArtists setup ended={typeof spotify === 'string' ? spotify : null} available={state.available} connected={connected} lacks={state.account?.lacks ?? false} hasPlays={state.plays !== null} />
          )}
          <PlayingSoon artists={soon} />
          <section className="rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
            <FollowSearch />
          </section>
          <p role="status" className="text-sm text-gray-600 dark:text-gray-400">{followed === 0 ? 'You follow nobody yet.' : `You follow ${followed.toLocaleString('en-US')} ${followed === 1 ? 'artist' : 'artists'}.`}</p>
        </div>
      ),
      filled: followed > 0,
    };
  },
  async news() {
    return { content: <NotificationsTab brief />, filled: true };
  },
};

/** A new user's first minutes (#198): four questions, each of which can be skipped. */
export default async function WelcomePage({ searchParams }: { searchParams: Promise<{ step?: Query; spotify?: Query }> }) {
  const session = await auth();
  if (!session) redirect('/login');
  const userId = parseInt(session.user.id);
  const [at, query] = await Promise.all([getSetup(userId), searchParams]);
  if (at === null) redirect('/');
  const step = isStep(query.step) ? query.step : at;
  const { content, filled } = await VIEWS[step](userId, query.spotify);
  return <SetupFrame step={step} username={session.user.username} filled={filled}>{content}</SetupFrame>;
}
