import Link from 'next/link';
import { Plus } from 'lucide-react';
import FollowSearch from './FollowSearch';

export default function ArtistManager({ followedCount }: { followedCount: number }) {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6 mb-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-semibold">Your followed artists</h2>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Following <span className="font-semibold">{followedCount}</span> artists — these drive which concerts you see.
          </p>
        </div>
        <Link href="/artists/spotify" className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 font-medium text-white transition-colors hover:bg-blue-700">
          <Plus aria-hidden="true" className="h-4 w-4 flex-none" />
          Add from Spotify
        </Link>
      </div>

      <FollowSearch />
    </div>
  );
}
