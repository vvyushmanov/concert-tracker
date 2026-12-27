'use client';

import { useCallback, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import SetupAgain from '@/app/components/SetupAgain';
import type { Looking } from '@/lib/concertSearch/soon';
import CountriesTab from './CountriesTab';
import PrivacyTab from './PrivacyTab';
import NotificationsTab from './NotificationsTab';
import SpotifyTab from './SpotifyTab';
import CalendarTab from './CalendarTab';
import AccountTab from './AccountTab';
import BackupTab from './BackupTab';
import HomeCitySection from './HomeCitySection';
import TripLimits from './TripLimits';
import Visas from './Visas';

type Tab = 'user' | 'account' | 'countries' | 'notifications' | 'spotify' | 'calendar' | 'privacy' | 'backup';
const TABS: { id: Tab; label: string; about: string }[] = [
  { id: 'user', label: 'Home and trips', about: 'Choose where you set out from, and how you travel' },
  { id: 'account', label: 'Account', about: 'Choose how you sign in' },
  { id: 'countries', label: 'Countries', about: 'Choose which countries’ concerts you want to see' },
  { id: 'notifications', label: 'Notifications', about: 'Choose which new concerts you are told about' },
  { id: 'spotify', label: 'Spotify', about: 'Sign in with it, and count what you listen to' },
  { id: 'calendar', label: 'Calendar', about: 'Have the concerts you go to in your Google Calendar' },
  { id: 'privacy', label: 'Privacy', about: 'Control who can see your concerts on the map' },
  { id: 'backup', label: 'Backup', about: 'Take everything that is yours with you, or bring it back' },
];

export default function SettingsClient({ isAdmin, search }: { isAdmin: boolean; search: Looking | null }) {
  // The URL says which tab (`/settings?tab=notifications`): a link to one works on this page too.
  const params = useSearchParams();
  const [homeLoaded, setHomeLoaded] = useState(false);
  const [limitsLoaded, setLimitsLoaded] = useState(false);
  const onHomeLoaded = useCallback(() => setHomeLoaded(true), []);
  const onLimitsLoaded = useCallback(() => setLimitsLoaded(true), []);
  const activeTab = TABS.find((t) => t.id === params.get('tab'))?.id ?? 'user';
  const setActiveTab = (tab: Tab) => window.history.replaceState(null, '', tab === 'user' ? '/settings' : `/settings?tab=${tab}`);

  return (
    <div className="min-h-page bg-gray-50 dark:bg-gray-900">
    <div className="page-column py-6 sm:py-8">
    <div className="max-w-4xl">
      <div className="mb-6">
        <h1 className="text-4xl font-bold mb-2">Settings</h1>
        <p className="text-gray-600 dark:text-gray-400">{TABS.find((tab) => tab.id === activeTab)?.about}</p>
      </div>

      {/* Tab Navigation */}
      <div className="mb-6 border-b border-gray-200 dark:border-gray-700">
        <nav aria-label="Settings" className="-mb-px flex flex-wrap gap-x-4 sm:gap-x-8">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              aria-current={activeTab === tab.id ? 'true' : undefined}
              className={`py-4 px-1 border-b-2 font-medium text-sm whitespace-nowrap ${
                activeTab === tab.id
                  ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 hover:border-gray-300'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* Render Tab Content */}
      {activeTab === 'countries' ? (
        <CountriesTab isAdmin={isAdmin} search={search} />
      ) : activeTab === 'privacy' ? (
        <PrivacyTab />
      ) : activeTab === 'notifications' ? (
        <NotificationsTab onHomeCity={() => setActiveTab('user')} />
      ) : activeTab === 'account' ? (
        <AccountTab ended={params.get('google')} />
      ) : activeTab === 'spotify' ? (
        <SpotifyTab isAdmin={isAdmin} ended={params.get('spotify')} />
      ) : activeTab === 'calendar' ? (
        <CalendarTab isAdmin={isAdmin} ended={params.get('google')} />
      ) : activeTab === 'backup' ? (
        <BackupTab isAdmin={isAdmin} ended={params.get('google')} />
      ) : (
        <>
          <HomeCitySection onLoaded={onHomeLoaded} />
          <TripLimits settled={homeLoaded} onLoaded={onLimitsLoaded} />
          <Visas settled={homeLoaded && limitsLoaded} />
          <section aria-labelledby="setup-title" className="rounded-lg bg-white p-6 text-gray-900 shadow-md dark:bg-gray-800 dark:text-gray-100">
            <h2 id="setup-title" className="text-lg font-semibold">The first steps</h2>
            <p className="mb-3 mt-1 text-sm text-gray-600 dark:text-gray-400">The questions of your first visit once more, with what you have set. Some may be new.</p>
            <SetupAgain step="city" className="min-h-[44px] rounded-md border border-gray-300 px-4 text-sm font-semibold hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700">Go through the setup again</SetupAgain>
          </section>
        </>
      )}
    </div>
    </div>
    </div>
  );
}
