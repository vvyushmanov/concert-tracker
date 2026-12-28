'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

import { Busy } from '@/app/components/Waiting';
/** While a search runs, the page looks again so often. */
const AGAIN_MS = 5000;

/** Asks about the next artists now. `price`: what one question costs, in dollars. */
export default function SearchNow({ isRunning, price }: { isRunning: boolean; price: number }) {
  const router = useRouter();
  const [most, setMost] = useState('5');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!isRunning) return;
    const id = setInterval(() => router.refresh(), AGAIN_MS);
    return () => clearInterval(id);
  }, [isRunning, router]);

  const start = async () => {
    setStarting(true);
    setError(null);
    const r = await fetch('/api/admin/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ most: Number(most) }) }).catch(() => null);
    if (!r?.ok) setError((await r?.json().catch(() => null))?.error ?? "The search couldn't be started. Try again.");
    router.refresh();
    setStarting(false);
  };

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm text-gray-700 dark:text-gray-300">
          Artists
          <input
            type="number" min={1} max={100} value={most} onChange={(e) => setMost(e.target.value)} disabled={isRunning || starting}
            className="mt-1 block w-24 rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
          />
        </label>
        <button
          type="button" onClick={start} disabled={isRunning || starting}
          className="rounded-md bg-blue-600 px-4 py-2 text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-600"
        >
          {isRunning ? <Busy>Searching…</Busy> : 'Search now'}
        </button>
      </div>
      <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
        Asks about the artists that are next, at about ${price.toFixed(2)} each. The limits of the day and the month hold for it, too.
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">{error}</p>}
    </div>
  );
}
