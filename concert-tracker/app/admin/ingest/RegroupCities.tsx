'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

import { Busy } from '@/app/components/Waiting';
/** Makes the listed changes, and only those: each has a key. */
export default function RegroupCities({ keys, moves }: { keys: string[]; moves: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const regroup = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch('/api/admin/cities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keys }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setMessage({ ok: result.outcome === 'DONE', text: [result.summary, result.error].filter(Boolean).join('. ') });
      router.refresh();
    } catch (e) {
      setMessage({ ok: false, text: `Could not regroup: ${e instanceof Error && e.message ? e.message : 'no answer from the server'}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      {keys.length > 0 && (
        <button
          onClick={regroup}
          disabled={busy}
          className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors dark:disabled:bg-gray-600"
        >
          {busy ? <Busy>Regrouping…</Busy> : `Regroup (${moves} moved)`}
        </button>
      )}
      <p role="status" className={message?.ok ? 'text-sm text-green-800 dark:text-green-300' : 'text-sm text-red-700 dark:text-red-400'}>{message?.text}</p>
    </div>
  );
}
