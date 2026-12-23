'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, RefreshCw } from 'lucide-react';
import FollowSearch from './FollowSearch';

const TONE = {
  ok: 'bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-300',
  info: 'bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-300',
  err: 'bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-300',
};

export default function ArtistManager({ followedCount }: { followedCount: number }) {
  const router = useRouter();
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<{ kind: keyof typeof TONE; text: string } | null>(null);

  async function syncLastfm() {
    setSyncing(true);
    setMessage(null);
    try {
      const res = await fetch('/api/artists/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        // 409: another sync of theirs is running. Nothing went wrong.
        setMessage({ kind: res.status === 409 ? 'info' : 'err', text: data.error || 'Sync failed.' });
      } else {
        setMessage({ kind: 'ok', text: `Synced ${data.synced} artists (${data.created} new, ${data.updated} updated).` });
        router.refresh();
      }
    } catch {
      setMessage({ kind: 'err', text: 'Sync failed (network).' });
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6 mb-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-semibold">Your followed artists</h2>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Following <span className="font-semibold">{followedCount}</span> artists — these drive which concerts you see.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
        <Link href="/artists/spotify" className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 font-medium text-white transition-colors hover:bg-blue-700">
          <Plus aria-hidden="true" className="h-4 w-4 flex-none" />
          Add from Spotify
        </Link>
        <button
          onClick={syncLastfm}
          disabled={syncing}
          className={`px-4 py-2 rounded-lg font-medium transition-colors ${
            syncing ? 'bg-gray-300 dark:bg-gray-600 text-gray-500 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700 text-white'
          }`}
        >
          {syncing ? 'Syncing…' : (
            <span className="inline-flex items-center gap-2">
              <RefreshCw aria-hidden="true" className="h-4 w-4 flex-none" />
              Sync from Last.fm
            </span>
          )}
        </button>
        </div>
      </div>

      {message && (
        <div role="status" className={`mb-4 text-sm rounded-md px-3 py-2 ${TONE[message.kind]}`}>
          {message.text}
        </div>
      )}

      <FollowSearch />
    </div>
  );
}
