'use client';

import { useState, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import CountriesTab from './CountriesTab';
import PrivacyTab from './PrivacyTab';
import NotificationsTab from './NotificationsTab';
import SpotifyTab from './SpotifyTab';
import AccountTab from './AccountTab';
import HomeCitySection from './HomeCitySection';
import TripLimits from './TripLimits';
import { useFilterQuery } from '@/app/useFilterQuery';
import { filterPageHref } from '@/lib/concertFilters';

interface Setting {
  key: string;
  value: string;
  valueType: string;
}

type Tab = 'user' | 'account' | 'countries' | 'notifications' | 'spotify' | 'privacy';
const TABS: { id: Tab; label: string; about: string }[] = [
  { id: 'user', label: 'My Settings', about: 'Configure your personal settings' },
  { id: 'account', label: 'Account', about: 'Choose how you sign in' },
  { id: 'countries', label: 'Countries', about: 'Choose which countries’ concerts you want to see' },
  { id: 'notifications', label: 'Notifications', about: 'Choose which new concerts you are told about' },
  { id: 'spotify', label: 'Spotify', about: 'Sign in with it, and count what you listen to' },
  { id: 'privacy', label: 'Privacy', about: 'Control who can see your concerts on the map' },
];

type StatusMessage = { type: 'success' | 'error'; text: string } | null;

export default function SettingsClient({ isAdmin }: { isAdmin: boolean }) {
  const router = useRouter();
  const filterQuery = useFilterQuery();
  const [settings, setSettings] = useState<Setting[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<StatusMessage>(null);
  // The URL says which tab (`/settings?tab=notifications`): a link to one works on this page too.
  const params = useSearchParams();
  const activeTab = TABS.find((t) => t.id === params.get('tab'))?.id ?? 'user';
  const setActiveTab = (tab: Tab) => window.history.replaceState(null, '', tab === 'user' ? '/settings' : `/settings?tab=${tab}`);

  useEffect(() => {
    fetchSettings();
  }, [activeTab]);

  const fetchSettings = async () => {
    // Skip fetching for tabs that handle their own data fetching
    if (activeTab !== 'user') {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const endpoint = '/api/settings/user';
      const response = await fetch(endpoint);
      
      if (response.status === 403) {
        setMessage({ type: 'error', text: 'Access denied' });
        setLoading(false);
        return;
      }
      
      if (!response.ok) throw new Error('Failed to fetch settings');
      const data = await response.json();
      setSettings(data);
    } catch (error) {
      console.error('Error fetching settings:', error);
      setMessage({ type: 'error', text: 'Failed to load settings' });
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (key: string, newValue: string) => {
    setSettings((prev) =>
      prev.map((setting) =>
        setting.key === key ? { ...setting, value: newValue } : setting
      )
    );
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);

    try {
      const response = await fetch('/api/settings/user', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings)
      });

      if (!response.ok) throw new Error('Failed to save settings');

      setMessage({ type: 'success', text: 'Settings saved successfully.' });
      router.refresh();
    } catch (error) {
      console.error('Error saving settings:', error);
      setMessage({ type: 'error', text: 'Failed to save settings' });
    } finally {
      setSaving(false);
    }
  };

  const renderInput = (setting: Setting) => {
    const commonClasses = 'w-full px-3 py-2 border border-gray-300 bg-white rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-900 placeholder:text-gray-500 dark:placeholder:text-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100';

    switch (setting.valueType) {
      case 'int':
        return (
          <input
            type="number"
            id={setting.key}
            value={setting.value}
            onChange={(e) => handleChange(setting.key, e.target.value)}
            className={commonClasses}
          />
        );

      case 'bool':
        return (
          <label className="flex items-center space-x-2 cursor-pointer">
            <input
              type="checkbox"
              checked={setting.value === 'true'}
              onChange={(e) => handleChange(setting.key, e.target.checked ? 'true' : 'false')}
              className="w-5 h-5 text-blue-600 rounded focus:ring-2 focus:ring-blue-500"
            />
            <span className="text-sm text-gray-700 dark:text-gray-300">
              {setting.value === 'true' ? 'Enabled' : 'Disabled'}
            </span>
          </label>
        );

      default:
        return (
          <input
            type="text"
            id={setting.key}
            value={setting.value}
            onChange={(e) => handleChange(setting.key, e.target.value)}
            className={commonClasses}
            placeholder={setting.key === 'LASTFM_USER' ? 'Your Last.fm username' : ''}
          />
        );
    }
  };

  if (loading) {
    return (
      <div className="container mx-auto px-4 py-8">
        <div className="text-center">Loading settings...</div>
      </div>
    );
  }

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
        <CountriesTab isAdmin={isAdmin} />
      ) : activeTab === 'privacy' ? (
        <PrivacyTab />
      ) : activeTab === 'notifications' ? (
        <NotificationsTab onHomeCity={() => setActiveTab('user')} />
      ) : activeTab === 'account' ? (
        <AccountTab ended={params.get('google')} />
      ) : activeTab === 'spotify' ? (
        <SpotifyTab isAdmin={isAdmin} ended={params.get('spotify')} />
      ) : (
        <>
          <HomeCitySection />
          <TripLimits />

          {message && (
            <div
              className={`mb-6 p-4 rounded-md ${
                message.type === 'success'
                  ? 'bg-green-50 text-green-800 border border-green-200 dark:bg-green-950 dark:text-green-200 dark:border-green-800'
                  : 'bg-red-50 text-red-800 border border-red-200 dark:bg-red-950 dark:text-red-200 dark:border-red-800'
              }`}
            >
              {message.text}
            </div>
          )}

          <div className="bg-white rounded-lg shadow-md p-6 space-y-6 dark:bg-gray-800">
            {settings.length === 0 ? (
              <div className="text-center text-gray-600 py-4 dark:text-gray-400">No settings found</div>
            ) : (
              settings.map((setting) => (
                <div key={setting.key} className="border-b border-gray-200 pb-6 last:border-b-0 last:pb-0 dark:border-gray-700">
                  <label htmlFor={setting.key} className="block mb-2">
                    <span className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                      {setting.key.replace(/_/g, ' ')}
                    </span>
                    <span className="block text-xs text-gray-500 mt-1 dark:text-gray-400">
                      {setting.key === 'MIN_PLAYCOUNT' && 'Minimum playcount to include artists'}
                      {setting.key === 'LASTFM_USER' && 'Your Last.fm username for tracking'}
                    </span>
                  </label>
                  {renderInput(setting)}
                </div>
              ))
            )}
          </div>

          <div className="mt-6 flex justify-end space-x-4">
            <button
              onClick={() => router.push(filterPageHref('/', filterQuery))}
              className="px-6 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              disabled={saving}
              className="px-6 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors dark:disabled:bg-gray-600"
            >
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </>
      )}
    </div>
    </div>
    </div>
  );
}
