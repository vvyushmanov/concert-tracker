'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

import { Busy } from '@/app/components/Waiting';
/** Puts every batch that wasn't (fully) written back in the queue. */
export default function RetryFailed({ count }: { count: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const retry = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch('/api/ingest/retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setMessage({ ok: true, text: `Back in the queue: ${result.requeued}` });
      router.refresh();
    } catch (e) {
      setMessage({ ok: false, text: `Could not retry: ${e instanceof Error && e.message ? e.message : 'no answer from the server'}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      {count > 0 && (
        <button
          onClick={retry}
          disabled={busy}
          className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors dark:disabled:bg-gray-600"
        >
          {busy ? <Busy>Retrying…</Busy> : `Retry all (${count})`}
        </button>
      )}
      <p role="status" className={message?.ok ? 'text-sm text-green-800 dark:text-green-200' : 'text-sm text-red-700 dark:text-red-400'}>{message?.text}</p>
    </div>
  );
}
