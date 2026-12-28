'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Plus } from 'lucide-react';

import { Spinner } from '@/app/components/Waiting';
export default function FollowButton({
  artistId,
  initialFollowing,
}: {
  artistId: number;
  initialFollowing: boolean;
}) {
  const [following, setFollowing] = useState(initialFollowing);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const router = useRouter();

  async function toggle() {
    setBusy(true);
    setFailed(false);
    const r = await (following
      ? fetch(`/api/user-artists?artistId=${artistId}`, { method: 'DELETE' })
      : fetch('/api/user-artists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ artistId }) })
    ).catch(() => null);
    setBusy(false);
    if (!r?.ok) return setFailed(true);
    setFollowing(!following);
    router.refresh();
  }

  return (
    <>
      <button
        onClick={toggle}
        disabled={busy}
        title={following ? 'Click to unfollow' : 'Follow this artist'}
        className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
          following
            ? 'bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 hover:bg-red-600 hover:text-white'
            : 'bg-blue-600 text-white hover:bg-blue-700'
        }`}
      >
        <span className="inline-flex items-center gap-1.5">
          {busy ? <Spinner /> : following ? (
            <Check aria-hidden="true" className="h-4 w-4 flex-none" />
          ) : (
            <Plus aria-hidden="true" className="h-4 w-4 flex-none" />
          )}
          {following ? 'Following' : 'Follow'}
        </span>
      </button>
      {failed && <p role="alert" className="text-sm text-red-700 dark:text-red-400">That didn&apos;t work. Try again.</p>}
    </>
  );
}
