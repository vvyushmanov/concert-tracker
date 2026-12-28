'use client';

import { forwardRef, useRef, useState, type FormEvent } from 'react';
import { Pencil } from 'lucide-react';

import { Busy } from '@/app/components/Waiting';
const button = 'min-h-[44px] flex-none rounded-lg px-4 text-sm font-medium';

/** The name of a saved trip, and a field to change it. */
const Name = forwardRef<HTMLHeadingElement, { name: string; onSave: (name: string) => Promise<boolean | null> }>(function Name({ name, onSave }, title) {
  const [draft, setDraft] = useState<string | null>(null);
  const [state, setState] = useState<'open' | 'saving' | 'failed'>('open');
  /** From the page, or saved here a moment ago. */
  const [shown, setShown] = useState(name);
  const [loaded, setLoaded] = useState(name);
  if (loaded !== name) {
    setLoaded(name);
    setShown(name);
  }
  const pencil = useRef<HTMLButtonElement>(null);

  const close = () => {
    setDraft(null);
    setState('open');
    setTimeout(() => pencil.current?.focus()); // the field is gone
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const next = draft!.trim();
    if (!next || next === shown) return close();
    setState('saving');
    if (!(await onSave(next))) return setState('failed');
    setShown(next);
    close();
  };

  if (draft === null) {
    return (
      <div className="flex items-start gap-1">
        <h1 ref={title} tabIndex={-1} className="min-w-0 break-words text-4xl font-bold outline-none">{shown}</h1>
        <button ref={pencil} type="button" onClick={() => setDraft(shown)} aria-label="Rename the trip" title="Rename" className="grid h-11 w-11 flex-none place-items-center rounded-lg text-gray-600 hover:bg-gray-200 dark:text-gray-400 dark:hover:bg-gray-800">
          <Pencil aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <h1 className="sr-only">{shown}</h1>
      <input
        autoFocus value={draft} maxLength={100} aria-label="Name of the trip"
        onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && close()}
        className="min-h-[44px] w-full max-w-md rounded-lg border border-gray-300 bg-white px-3 text-lg font-semibold dark:border-gray-600 dark:bg-gray-800"
      />
      <button type="submit" disabled={state === 'saving'} className={`${button} bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50`}>{state === 'saving' ? <Busy>Saving…</Busy> : 'Save name'}</button>
      <button type="button" onClick={close} className={`${button} hover:bg-gray-200 dark:hover:bg-gray-800`}>Cancel</button>
      {state === 'failed' && <p role="alert" className="w-full text-sm text-red-700 dark:text-red-400">The name is not saved. Try again in a moment.</p>}
    </form>
  );
});
export default Name;
