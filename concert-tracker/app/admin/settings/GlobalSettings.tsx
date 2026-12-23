'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';

interface Setting {
  key: string;
  value: string;
  valueType: string;
}

interface Country {
  id: number;
  name: string;
  code: string;
  createdAt: number;
  updatedAt: number;
}

/** GET /api/admin/flights. */
interface FlightsStatus {
  enabled: boolean;
  paid: { today: number; month: number; perDay: number; perMonth: number };
  pauses: { source: string; until: number; reason: string }[];
}
const FLIGHT_SOURCE: Record<string, string> = { TRAVELPAYOUTS_TOKEN: 'aviasales', IGNAV_API_KEY: 'ignav' };

function FlightSourceStatus({ source, status }: { source: string; status: FlightsStatus }) {
  const pause = status.pauses.find((p) => p.source === source);
  return (
    <div className="mt-2 text-sm text-gray-600">
      {source === 'ignav' && (
        <p>
          Requests used: {status.paid.today} of {status.paid.perDay} today, {status.paid.month} of {status.paid.perMonth} in 30 days
        </p>
      )}
      {!status.enabled && <p>Flight searches are off on this server (FLIGHTS_JOB_ENABLED)</p>}
      {pause && (
        <p className="font-medium text-amber-800">
          Not answering ({pause.reason}): asked again after {new Date(pause.until * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}, or as soon as you save another key
        </p>
      )}
    </div>
  );
}

type StatusMessage = { type: 'success' | 'error'; text: string } | null;

export default function GlobalSettings() {
  const router = useRouter();
  const [settings, setSettings] = useState<Setting[]>([]);
  const [countries, setCountries] = useState<Country[]>([]);
  const [filteredCountries, setFilteredCountries] = useState<Country[]>([]);
  const [flights, setFlights] = useState<FlightsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<StatusMessage>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [newCountryInput, setNewCountryInput] = useState('');
  const [addingCountry, setAddingCountry] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Country | null>(null);
  const [deletingCountryId, setDeletingCountryId] = useState<number | null>(null);
  const [errorModal, setErrorModal] = useState<{ title: string; message: string } | null>(null);
  const [metaRefreshing, setMetaRefreshing] = useState(false);

  useEffect(() => {
    fetchData();
    // Reflect an already-running global metadata refresh on load.
    fetch('/api/admin/metadata/refresh')
      .then((r) => r.json())
      .then((d) => { if (d.isRefreshing) setMetaRefreshing(true); })
      .catch(() => {});
  }, []);

  // Poll global metadata refresh status while running.
  useEffect(() => {
    if (!metaRefreshing) return;
    const id = setInterval(async () => {
      try {
        const r = await fetch('/api/admin/metadata/refresh');
        const d = await r.json();
        if (!d.isRefreshing) {
          setMetaRefreshing(false);
          setMessage({ type: 'success', text: 'Global metadata refresh complete.' });
          router.refresh();
        }
      } catch {
        /* ignore poll errors */
      }
    }, 3000);
    return () => clearInterval(id);
  }, [metaRefreshing, router]);

  const handleGlobalMetadataRefresh = async () => {
    setMessage(null);
    try {
      const r = await fetch('/api/admin/metadata/refresh', { method: 'POST' });
      const d = await r.json();
      if (!r.ok) {
        setMessage({ type: 'error', text: d.error || 'Failed to start metadata refresh' });
        return;
      }
      setMetaRefreshing(true);
      setMessage({ type: 'success', text: d.message || 'Global metadata refresh started.' });
    } catch {
      setMessage({ type: 'error', text: 'Failed to start metadata refresh' });
    }
  };

  useEffect(() => {
    // Filter countries based on search query
    if (!searchQuery.trim()) {
      setFilteredCountries(countries);
    } else {
      const query = searchQuery.toLowerCase();
      const filtered = countries.filter(country =>
        country.name.toLowerCase().includes(query) ||
        country.code.toLowerCase().includes(query)
      );
      setFilteredCountries(filtered);
    }
  }, [searchQuery, countries]);

  const fetchData = async () => {
    setLoading(true);
    try {
      // Fetch global settings
      const settingsResponse = await fetch('/api/settings/global');
      if (settingsResponse.status === 403) {
        setMessage({ type: 'error', text: 'Access denied' });
        setLoading(false);
        return;
      }
      if (!settingsResponse.ok) throw new Error('Failed to fetch settings');
      const settingsData = await settingsResponse.json();
      setSettings(settingsData);

      const flightsResponse = await fetch('/api/admin/flights');
      if (flightsResponse.ok) setFlights(await flightsResponse.json());

      // Fetch countries
      const countriesResponse = await fetch('/api/settings/countries');
      if (!countriesResponse.ok) throw new Error('Failed to fetch countries');
      const countriesData = await countriesResponse.json();
      setCountries(countriesData);
      setFilteredCountries(countriesData);
    } catch (error) {
      console.error('Error fetching data:', error);
      setMessage({ type: 'error', text: 'Failed to load admin settings' });
    } finally {
      setLoading(false);
    }
  };

  const handleAddCountry = async () => {
    const trimmed = newCountryInput.trim();
    if (!trimmed) {
      setMessage({ type: 'error', text: 'Please enter a country name or code' });
      return;
    }

    setAddingCountry(true);
    setMessage(null);

    try {
      const response = await fetch('/api/settings/countries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: trimmed })
      });

      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to add country');
      }

      setCountries(prev => {
        const filtered = prev.filter(c => c.id !== result.country.id);
        return [...filtered, result.country].sort((a, b) => a.name.localeCompare(b.name));
      });
      setNewCountryInput('');
      setMessage({ type: 'success', text: result.message || 'Country added successfully' });
    } catch (error: any) {
      console.error('Error adding country:', error);
      setMessage({ type: 'error', text: error.message || 'Failed to add country' });
    } finally {
      setAddingCountry(false);
    }
  };

  const handleDeleteCountry = async () => {
    if (!deleteTarget) return;
    const countryId = deleteTarget.id;
    const countryName = deleteTarget.name;

    setDeletingCountryId(countryId);
    setMessage(null);

    try {
      const response = await fetch('/api/settings/countries', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: countryId })
      });

      const result = await response.json();

      if (!response.ok || !result.success) {
        // Show error in modal
        setErrorModal({
          title: 'Cannot Delete Country',
          message: result.error || 'Failed to delete country'
        });
        setDeleteTarget(null);
        return;
      }

      setCountries(prev => prev.filter(c => c.id !== countryId));
      setMessage({ type: 'success', text: result.message || 'Country deleted' });
      setDeleteTarget(null);
    } catch (error: any) {
      console.error('Error deleting country:', error);
      setErrorModal({
        title: 'Error',
        message: error.message || 'An unexpected error occurred while deleting the country'
      });
      setDeleteTarget(null);
    } finally {
      setDeletingCountryId(null);
    }
  };

  const handleSettingChange = (key: string, newValue: string) => {
    setSettings((prev) =>
      prev.map((setting) =>
        setting.key === key ? { ...setting, value: newValue } : setting
      )
    );
  };

  const handleSaveSettings = async () => {
    setSaving(true);
    setMessage(null);

    try {
      const response = await fetch('/api/settings/global', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings)
      });

      if (!response.ok) throw new Error('Failed to save settings');

      setMessage({ type: 'success', text: 'Global settings saved successfully.' });
      router.refresh();
    } catch (error) {
      console.error('Error saving settings:', error);
      setMessage({ type: 'error', text: 'Failed to save settings' });
    } finally {
      setSaving(false);
    }
  };

  const renderInput = (setting: Setting) => {
    const commonClasses = 'w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-900';

    switch (setting.valueType) {
      case 'int':
        return (
          <input
            type="number"
            id={setting.key}
            value={setting.value}
            onChange={(e) => handleSettingChange(setting.key, e.target.value)}
            className={commonClasses}
          />
        );

      case 'bool':
        return (
          <label className="flex items-center space-x-2 cursor-pointer">
            <input
              type="checkbox"
              checked={setting.value === 'true'}
              onChange={(e) => handleSettingChange(setting.key, e.target.checked ? 'true' : 'false')}
              className="w-5 h-5 text-blue-600 rounded focus:ring-2 focus:ring-blue-500"
            />
            <span className="text-sm text-gray-700">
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
            onChange={(e) => handleSettingChange(setting.key, e.target.value)}
            className={commonClasses}
          />
        );
    }
  };

  if (loading) {
    return (
      <div className="text-center py-8">
        <div className="text-gray-600">Loading admin settings...</div>
      </div>
    );
  }

  const sortedCountries = [...filteredCountries].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div>
      {message && (
        <div
          className={`mb-6 p-4 rounded-md ${
            message.type === 'success'
              ? 'bg-green-50 text-green-800 border border-green-200'
              : 'bg-red-50 text-red-800 border border-red-200'
          }`}
        >
          {message.text}
        </div>
      )}

      {/* Global Settings Section */}
      <div className="bg-white rounded-lg shadow-md p-6 mb-6">
        <h2 className="text-2xl font-semibold text-gray-900 mb-4">API keys and defaults</h2>
        <p className="text-sm text-gray-600 mb-6">
          Configure system-wide settings that apply to all users
        </p>

        <div className="space-y-6">
          {settings.length === 0 ? (
            <div className="text-center text-gray-600 py-4">No settings found</div>
          ) : (
            settings.map((setting) => (
              <div key={setting.key} className="border-b border-gray-200 pb-6 last:border-b-0 last:pb-0">
                <label htmlFor={setting.key} className="block mb-2">
                  <span className="text-sm font-semibold text-gray-700">
                    {setting.key.replace(/_/g, ' ')}
                  </span>
                  <span className="block text-xs text-gray-500 mt-1">
                    {setting.key === 'FANART_API_KEY' && 'API key for fetching artist images from Fanart.tv'}
                    {setting.key === 'TRAVELPAYOUTS_TOKEN' && 'Travelpayouts API token: flight times and prices from Aviasales, for all upcoming concerts (free)'}
                    {setting.key === 'IGNAV_API_KEY' && 'Ignav API key: live flight prices for saved concerts (1,000 free requests, then paid)'}
                    {setting.key === 'SPOTIFY_CLIENT_ID' && 'Client ID of your app at developer.spotify.com: users can sign in with Spotify then, and what they listen to is counted'}
                    {setting.key === 'SPOTIFY_CLIENT_SECRET' && 'Client secret of the same app'}
                    {setting.key === 'GOOGLE_CLIENT_ID' && 'Client ID of your app at console.cloud.google.com: users can sign in with Google then. docs/SIGN_IN.md says how to make one'}
                    {setting.key === 'GOOGLE_CLIENT_SECRET' && 'Client secret of the same app'}
                    {setting.key === 'SETLISTFM_API_KEY' && 'setlist.fm API key (free at setlist.fm/settings/api): concert pages show what the bands have played lately'}
                    {setting.key === 'LASTFM_API_KEY' && 'Global Last.fm API key - used as fallback when users don\'t have their own API key configured'}
                  </span>
                </label>
                {renderInput(setting)}
                {flights && setting.value && FLIGHT_SOURCE[setting.key] && <FlightSourceStatus source={FLIGHT_SOURCE[setting.key]} status={flights} />}
              </div>
            ))
          )}
        </div>

        <div className="mt-6 flex justify-end">
          <button
            onClick={handleSaveSettings}
            disabled={saving}
            className="px-6 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors"
          >
            {saving ? 'Saving...' : 'Save Global Settings'}
          </button>
        </div>
      </div>

      {/* Global Country Management Section */}
      <div className="bg-white rounded-lg shadow-md p-6">
        <h2 className="text-2xl font-semibold text-gray-900 mb-2">Countries</h2>
        <p className="text-sm text-gray-600 mb-6">
          The countries people can put on their lists. Each user picks their own in their settings.
        </p>

        {/* Add Country Section */}
        <div className="mb-6 pb-6 border-b border-gray-200">
          <label htmlFor="new-country" className="block text-sm font-medium text-gray-700 mb-2">
            Add New Country
          </label>
          <div className="flex flex-wrap gap-3">
            <input
              id="new-country"
              type="text"
              value={newCountryInput}
              onChange={(e) => setNewCountryInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAddCountry()}
              placeholder="Country name or ISO code (e.g., Spain or ES)"
              className="min-w-0 flex-1 basis-48 px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-900"
            />
            <button
              onClick={handleAddCountry}
              disabled={addingCountry}
              className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors"
            >
              {addingCountry ? 'Adding...' : 'Add Country'}
            </button>
          </div>
        </div>

        {/* Search Bar */}
        <div className="mb-4">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search countries"
            placeholder="Search by name or code..."
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-900"
          />
        </div>

        {/* Countries List */}
        <div className="space-y-2">
          {sortedCountries.length === 0 ? (
            <div className="text-center text-gray-600 py-8">
              {searchQuery ? 'No countries match your search' : 'No countries found'}
            </div>
          ) : (
            sortedCountries.map((country) => (
              <div
                key={country.id}
                className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-md border bg-gray-50 border-gray-200"
              >
                <div className="flex items-center gap-3">
                  <div>
                    <div className="text-sm font-medium text-gray-900">{country.name}</div>
                    <div className="text-xs text-gray-500 uppercase">{country.code}</div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    onClick={() => setDeleteTarget(country)}
                    disabled={deletingCountryId === country.id}
                    className="px-3 py-1 text-sm text-red-600 hover:text-red-800 disabled:text-gray-400"
                  >
                    {deletingCountryId === country.id ? 'Deleting...' : 'Delete'}
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="mt-4 text-sm text-gray-500">
          Showing {sortedCountries.length} of {countries.length} countries
          {searchQuery && ` matching "${searchQuery}"`}
        </div>

        <p className="mt-2 text-sm text-gray-500">A country with concerts or cities can&apos;t be deleted.</p>
      </div>

      {/* Maintenance Section */}
      <div className="bg-white rounded-lg shadow-md p-6 mt-6">
        <h2 className="text-2xl font-semibold text-gray-900 mb-2">Maintenance</h2>
        <p className="text-sm text-gray-600 mb-4">
          Backfill missing artist metadata (MusicBrainz IDs + images from Fanart.tv) for <strong>all</strong> artists
          in the database. Newly added/followed artists are enriched automatically — use this for a one-time backfill of
          existing artists. This can take several minutes (MusicBrainz is rate-limited).
        </p>
        <button
          onClick={handleGlobalMetadataRefresh}
          disabled={metaRefreshing}
          className="px-6 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors"
        >
          {metaRefreshing ? 'Refreshing all metadata…' : 'Refresh all artist metadata'}
        </button>
      </div>

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-40 px-4">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-4">Delete Country</h3>
            <p className="text-sm text-gray-600 mb-6">
              Are you sure you want to delete <strong>{deleteTarget.name}</strong> ({deleteTarget.code.toUpperCase()})?
              This action cannot be undone and will only work if the country has no associated concerts or city mappings.
            </p>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setDeleteTarget(null)}
                disabled={deletingCountryId === deleteTarget.id}
                className="px-4 py-2 text-sm border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteCountry}
                disabled={deletingCountryId === deleteTarget.id}
                className="px-4 py-2 text-sm bg-red-600 text-white rounded-md hover:bg-red-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
              >
                {deletingCountryId === deleteTarget.id ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Error Modal */}
      {errorModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-40 px-4">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6">
            <div className="flex items-center mb-4">
              <div className="flex-shrink-0 w-10 h-10 rounded-full bg-red-100 flex items-center justify-center">
                <svg className="w-6 h-6 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </div>
              <h3 className="ml-3 text-lg font-semibold text-gray-900">{errorModal.title}</h3>
            </div>
            <p className="text-sm text-gray-600 mb-6 ml-13">
              {errorModal.message}
            </p>
            <div className="flex justify-end">
              <button
                onClick={() => setErrorModal(null)}
                className="px-4 py-2 text-sm bg-gray-600 text-white rounded-md hover:bg-gray-700 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
