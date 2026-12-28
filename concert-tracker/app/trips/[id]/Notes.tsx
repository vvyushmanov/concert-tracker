'use client';

import { useState } from 'react';

import { Busy } from '@/app/components/Waiting';
/** The user's notes on a saved trip, like those on a concert. */
export default function Notes({ notes, onSave }: { notes: string; onSave: (notes: string) => Promise<boolean | null> }) {
  /** What is on the server: from the page, or saved here a moment ago. */
  const [stored, setStored] = useState(notes);
  const [draft, setDraft] = useState(notes);
  const [loaded, setLoaded] = useState(notes);
  const [state, setState] = useState<'open' | 'saving' | 'saved' | 'failed'>('open');
  // Changed on another device: what isn't saved here yet stays
  if (loaded !== notes) {
    setLoaded(notes);
    setStored(notes);
    if (draft === stored) setDraft(notes);
  }
  const dirty = draft.trim() !== stored.trim();

  const save = async () => {
    setState('saving');
    const text = draft.trim();
    if (!(await onSave(text))) return setState('failed');
    setStored(text);
    setState('saved');
  };
  return (
    <section aria-labelledby="notes-title" className="rounded-xl bg-white p-4 dark:bg-gray-800">
      <h2 id="notes-title" className="text-lg font-semibold"><label htmlFor="trip-notes">Notes</label></h2>
      <textarea
        id="trip-notes" value={draft} rows={4} placeholder="Bookings, addresses, who to meet"
        onChange={(e) => { setDraft(e.target.value); setState('open'); }}
        className="mt-2 w-full rounded-lg border border-gray-300 bg-white p-2.5 dark:border-gray-600 dark:bg-gray-900"
      />
      <div aria-live="polite" className="mt-1 flex min-h-11 flex-wrap items-center gap-3 text-sm">
        {dirty ? (
          <>
            <button type="button" onClick={save} disabled={state === 'saving'} className="min-h-[44px] rounded-lg border border-gray-300 px-4 font-medium hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-700">{state === 'saving' ? <Busy>Saving…</Busy> : 'Save notes'}</button>
            <button type="button" onClick={() => setDraft(stored)} className="min-h-[44px] font-medium underline underline-offset-2 text-gray-600 dark:text-gray-400">Undo changes</button>
            {state === 'failed' && <span className="text-red-700 dark:text-red-400">Not saved. Try again in a moment.</span>}
          </>
        ) : state === 'saved' && <span className="text-gray-600 dark:text-gray-400">Notes saved</span>}
      </div>
    </section>
  );
}
