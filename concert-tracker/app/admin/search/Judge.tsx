'use client';

import { useState } from 'react';

type Word = 'right' | 'wrong';
const button = 'rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium hover:bg-gray-100 disabled:opacity-60 dark:border-gray-600 dark:hover:bg-gray-700';

/** Is this concert right? `name` says which one, for whoever can't see the row; `was` is what somebody has said before, and `reason` why. */
export default function Judge({ id, name, was = null, reason = null }: { id: number; name: string; was?: Word | null; reason?: string | null }) {
  const [judged, setJudged] = useState<Word | null>(was);
  const [why, setWhy] = useState(reason ?? '');
  const [asksWhy, setAsksWhy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const say = async (word: Word | null) => {
    setBusy(true);
    setError(null);
    const r = await fetch(`/api/admin/search/claims/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ judged: word, ...(word === 'wrong' && { why }) }) }).catch(() => null);
    if (r?.ok) {
      setJudged(word);
      setAsksWhy(false);
      if (word === null) setWhy('');
    } else setError((await r?.json().catch(() => null))?.error ?? "That couldn't be saved. Try again.");
    setBusy(false);
  };

  return (
    <div className="mt-2" role="group" aria-label={name}>
      {judged ? (
        <p role="status" className="text-sm">
          {judged === 'right' ? 'Marked as right.' : `Marked as wrong${why.trim() && ` (${why.trim()})`}: this answer no longer counts.`}{' '}
          <button type="button" onClick={() => say(null)} disabled={busy} className="text-blue-700 underline dark:text-blue-400">Undo</button>
        </p>
      ) : asksWhy ? (
        <form onSubmit={(e) => { e.preventDefault(); void say('wrong'); }} className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 text-sm text-gray-700 dark:text-gray-300">
            What is wrong? (optional)
            <input
              value={why} onChange={(e) => setWhy(e.target.value)} maxLength={255} autoFocus
              className="mt-1 block w-full rounded-md border border-gray-300 bg-white px-3 py-1.5 text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
            />
          </label>
          <button type="submit" disabled={busy} className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60">Take it off</button>
          <button type="button" onClick={() => setAsksWhy(false)} disabled={busy} className={button}>Cancel</button>
        </form>
      ) : (
        <div className="flex gap-2">
          <button type="button" onClick={() => say('right')} disabled={busy} className={button}>Right</button>
          <button type="button" onClick={() => setAsksWhy(true)} disabled={busy} className={button}>Wrong</button>
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-sm text-red-700 dark:text-red-400">{error}</p>}
    </div>
  );
}
