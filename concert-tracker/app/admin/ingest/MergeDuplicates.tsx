'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

import { Busy } from '@/app/components/Waiting';
/** Merges the listed shows, and only those: each is the ids of its concerts. */
export default function MergeDuplicates({ shows }: { shows: number[][] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const merge = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch('/api/admin/duplicates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shows }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setMessage({ ok: result.outcome === 'DONE', text: [result.summary, result.error].filter(Boolean).join('. ') });
      router.refresh();
    } catch (e) {
      setMessage({ ok: false, text: `Could not merge: ${e instanceof Error && e.message ? e.message : 'no answer from the server'}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      {shows.length > 0 && (
        <button
          onClick={merge}
          disabled={busy}
          className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors dark:disabled:bg-gray-600"
        >
          {busy ? <Busy>Merging…</Busy> : `Merge all (${shows.length})`}
        </button>
      )}
      <p role="status" className={message?.ok ? 'text-sm text-green-800 dark:text-green-300' : 'text-sm text-red-700 dark:text-red-400'}>{message?.text}</p>
    </div>
  );
}
