'use client';

/** Looks for artists by name, to follow them or to stop. A name nobody here has yet can be added. */
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Plus } from 'lucide-react';

type SearchHit = { id: number; name: string; imageUrl: string | null; following: boolean };

export default function FollowSearch() {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [busyId, setBusyId] = useState<number | string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function runSearch(query: string) {
    const v = query.trim();
    if (v.length < 2) {
      setHits([]);
      return;
    }
    setSearching(true);
    try {
      const res = await fetch(`/api/artists/search?q=${encodeURIComponent(v)}`);
      const data = await res.json();
      setHits(data.artists || []);
    } catch {
      setHits([]);
    } finally {
      setSearching(false);
    }
  }

  function onSearchChange(v: string) {
    setQ(v);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (v.trim().length < 2) {
      setHits([]);
      return;
    }
    debounceRef.current = setTimeout(() => runSearch(v), 300);
  }

  async function follow(opts: { artistId?: number; name?: string }) {
    setBusyId(opts.artistId ?? opts.name ?? null);
    try {
      await fetch('/api/user-artists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts),
      });
      await runSearch(q); // re-fetch so the result list (and the "Add & follow" row) reflect the new state
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function unfollow(artistId: number) {
    setBusyId(artistId);
    try {
      await fetch(`/api/user-artists?artistId=${artistId}`, { method: 'DELETE' });
      await runSearch(q);
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  const exactHit = hits.some((h) => h.name.toLowerCase() === q.trim().toLowerCase());

  return (
    <div className="relative">
      <label htmlFor="follow-search" className="block text-sm font-medium mb-2">Follow an artist</label>
      <input
        id="follow-search"
        type="search"
        autoComplete="off"
        placeholder="Search artists to follow…"
        value={q}
        onChange={(e) => onSearchChange(e.target.value)}
        className="min-h-[44px] w-full px-4 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
      />
      {q.trim().length >= 2 && (
        <div className="mt-2 border border-gray-200 dark:border-gray-700 rounded-lg divide-y divide-gray-100 dark:divide-gray-700 max-h-72 overflow-y-auto">
          {searching && <div className="px-4 py-3 text-sm text-gray-600 dark:text-gray-400">Searching…</div>}
          {!searching && hits.length === 0 && (
            <div className="px-4 py-3 text-sm text-gray-600 dark:text-gray-400">No matches in the database.</div>
          )}
          {hits.map((h) => (
            <div key={h.id} className="flex items-center justify-between gap-3 px-4 py-2">
              <span className="min-w-0 break-words text-sm">{h.name}</span>
              {h.following ? (
                <button onClick={() => unfollow(h.id)} disabled={busyId === h.id} className="min-h-[36px] text-sm px-3.5 rounded-full bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600">
                  <span className="inline-flex items-center gap-1.5">
                    Following
                    <Check aria-hidden="true" className="h-3.5 w-3.5 flex-none" />
                  </span>
                </button>
              ) : (
                <button onClick={() => follow({ artistId: h.id })} disabled={busyId === h.id} className="min-h-[36px] text-sm px-3.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white">
                  <span className="inline-flex items-center gap-1.5">
                    <Plus aria-hidden="true" className="h-3.5 w-3.5 flex-none" />
                    Follow
                  </span>
                </button>
              )}
            </div>
          ))}
          {!searching && !exactHit && (
            <div className="flex items-center justify-between gap-3 px-4 py-2 bg-gray-50 dark:bg-gray-900/40">
              <span className="text-sm text-gray-600 dark:text-gray-400">Add new artist “{q.trim()}”</span>
              <button onClick={() => follow({ name: q.trim() })} disabled={busyId === q.trim()} className="min-h-[36px] text-sm px-3.5 rounded-full flex-none bg-green-700 hover:bg-green-800 text-white">
                <span className="inline-flex items-center gap-1.5">
                  <Plus aria-hidden="true" className="h-3.5 w-3.5 flex-none" />
                  Add &amp; follow
                </span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
