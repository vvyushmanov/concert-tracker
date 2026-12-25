'use client';

/** Into the setup of the first visit once more (#359), with everything as they left it. */
import { useState } from 'react';
import type { Step } from '@/lib/setupSteps';

export default function SetupAgain({ step, className, children }: { step: Step; className: string; children: React.ReactNode }) {
  const [state, setState] = useState<'busy' | 'failed' | null>(null);
  const begin = async () => {
    setState('busy');
    const r = await fetch('/api/settings/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ step }) }).catch(() => null);
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load: the pages the browser keeps are from before
    if (r?.ok) return window.location.assign('/welcome');
    setState('failed');
  };
  return (
    <>
      <button type="button" onClick={begin} disabled={state === 'busy'} className={className}>{children}</button>
      {state === 'failed' && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">That didn&rsquo;t work. Try again.</p>}
    </>
  );
}
