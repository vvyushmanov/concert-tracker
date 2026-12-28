'use client';

/** Looks for artists by name, to follow them or to stop. A name nobody here has yet can be added (WhoIsIt.tsx). Of whom they follow it says how many concerts there are, or that these are looked for. */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Plus } from 'lucide-react';
import Waiting from '@/app/components/Waiting';
import WhoIsIt, { type NewArtist } from './WhoIsIt';

type SearchHit = { id: number; name: string; imageUrl: string | null; following: boolean; search?: 'now' | 'later' | null; concerts?: number };
const LOOK_AGAIN_MS = 4000;
const ENOUGH_MS = 20_000;

function said({ search, concerts = 0 }: SearchHit): string {
  if (search === 'now') return 'Looking for concerts…';
  if (concerts > 0) return `${concerts} upcoming ${concerts === 1 ? 'concert' : 'concerts'}`;
  return search === 'later' ? 'Looked for over the next days' : 'No upcoming concerts in your countries';
}

export default function FollowSearch() {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [busyId, setBusyId] = useState<number | string | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  /** Whose follow or unfollow was not saved. By then the next name may be typed, so it stays and says who, and why. */
  const [notSaved, setNotSaved] = useState<string | null>(null);
  /** What is in the field now. */
  const typed = useRef('');
  /** The search on screen: an answer that a later one has overtaken is dropped. */
  const asked = useRef(0);
  /** It has no answer yet. */
  const isOpen = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ask = (name: string): Promise<SearchHit[] | null> => fetch(`/api/artists/search?q=${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(ENOUGH_MS) })
    .then(async (r) => (r.ok ? (await r.json()).artists : null))
    .catch(() => null);

  async function runSearch() {
    const v = typed.current.trim();
    const mine = ++asked.current;
    if (v.length < 2) {
      setHits([]);
      setSearching(false);
      isOpen.current = false;
      return;
    }
    setSearching(true);
    isOpen.current = true;
    const found = await ask(v);
    if (mine !== asked.current) return;
    isOpen.current = false;
    setHits(found ?? []);
    setSearchFailed(!found);
    setSearching(false);
  }

  function onSearchChange(v: string) {
    setQ(v);
    typed.current = v;
    setSearchFailed(false);
    asked.current++; // what is on its way is an answer to something else
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (v.trim().length < 2) runSearch(); // nothing to ask: only drops what is on its way
    else {
      setSearching(true); // from now on: until the answer is there nobody knows whether it is a new artist
      debounceRef.current = setTimeout(() => runSearch(), 300);
    }
  }

  async function change(id: number | string, name: string, request: () => Promise<Response>) {
    setBusyId(id);
    setNotSaved(null);
    const r = await request().catch(() => null);
    if (r?.ok) {
      const called = (await r.json().catch(() => null))?.artist?.name;
      // "Die Artzte" are Die Ärzte: under the name that was typed there is nobody
      if (called && typed.current.trim() === name) setQ(typed.current = called);
      await runSearch(); // re-fetch so the result list (and the row for a new artist) reflect the new state
      router.refresh();
    } else setNotSaved(`${name}: ${r?.status === 409 ? 'another artist with this name is here already.' : "that didn't work. Try again."}`);
    setBusyId(null);
  }
  const follow = (name: string, who: { artistId: number } | NewArtist) =>
    change('artistId' in who ? who.artistId : name, name, () => fetch('/api/user-artists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(who) }));
  const unfollow = (name: string, artistId: number) => change(artistId, name, () => fetch(`/api/user-artists?artistId=${artistId}`, { method: 'DELETE' }));

  const isLooking = hits.some((h) => h.search === 'now');
  useEffect(() => {
    if (!isLooking) return;
    // What has become of those on screen. One look at a time, and a search of the user's goes before it
    let isAsking = false;
    let isGone = false;
    const timer = setInterval(async () => {
      if (document.hidden || isAsking || isOpen.current) return;
      isAsking = true;
      const before = asked.current;
      const found = await ask(typed.current.trim());
      isAsking = false;
      if (found && !isGone && asked.current === before) setHits(found);
    }, LOOK_AGAIN_MS);
    return () => { isGone = true; clearInterval(timer); };
  }, [isLooking]);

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
      {notSaved && <p role="alert" className="mt-2 break-words text-sm text-red-700 dark:text-red-400">{notSaved}</p>}
      {q.trim().length >= 2 && (
        <div className="mt-2 border border-gray-200 dark:border-gray-700 rounded-lg divide-y divide-gray-100 dark:divide-gray-700 max-h-72 overflow-y-auto">
          {searching && <Waiting className="px-4 py-3">Searching…</Waiting>}
          {!searching && searchFailed && (
            <p role="alert" className="px-4 py-3 text-sm text-red-700 dark:text-red-400">The search didn&apos;t work. Try again.</p>
          )}
          {!searching && !searchFailed && hits.length === 0 && (
            <div className="px-4 py-3 text-sm text-gray-600 dark:text-gray-400">No matches in the database.</div>
          )}
          {hits.map((h) => (
            <div key={h.id} className="flex items-center justify-between gap-3 px-4 py-2">
              <span className="min-w-0 break-words text-sm">
                <span className="block">{h.name}</span>
                {h.following && <span className="block text-xs text-gray-600 dark:text-gray-400">{said(h)}</span>}
              </span>
              {h.following ? (
                <button onClick={() => unfollow(h.name, h.id)} disabled={busyId === h.id} className="min-h-[36px] text-sm px-3.5 rounded-full bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600">
                  <span className="inline-flex items-center gap-1.5">
                    Following
                    <Check aria-hidden="true" className="h-3.5 w-3.5 flex-none" />
                  </span>
                </button>
              ) : (
                <button onClick={() => follow(h.name, { artistId: h.id })} disabled={busyId === h.id} className="min-h-[36px] text-sm px-3.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white">
                  <span className="inline-flex items-center gap-1.5">
                    <Plus aria-hidden="true" className="h-3.5 w-3.5 flex-none" />
                    Follow
                  </span>
                </button>
              )}
            </div>
          ))}
          {!searching && !searchFailed && !exactHit && (
            <WhoIsIt key={q.trim()} typed={q.trim()} isBusy={busyId === q.trim()} onFollow={(who) => follow(q.trim(), who)} />
          )}
        </div>
      )}
    </div>
  );
}
