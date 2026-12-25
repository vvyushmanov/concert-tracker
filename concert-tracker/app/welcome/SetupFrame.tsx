'use client';

/** What is around each step of the setup (#198): where one is, and the ways on, back and out. */
import { type ReactNode, useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import type { Step } from '@/lib/setupSteps';
import { BeforeNext } from './beforeNext';

const TEXT: Record<Step, { title: string; about: string }> = {
  city: { title: 'Where do you live?', about: 'Concerts then show how far away they are, how long the flight takes and what it costs. Only you see it.' },
  countries: { title: 'Where would you go to a concert?', about: 'You see the concerts in these countries. If you choose none, you see all of them.' },
  artists: { title: 'Whom do you want to see?', about: 'Your list shows the concerts of the artists you follow.' },
  news: { title: 'Should we tell you about new concerts?', about: 'Which ones you hear about can be narrowed down in the settings: by country, by distance, or only your favorites.' },
  more: { title: 'Before you go', about: 'If you like: it makes the app better for you.' },
};
const button = 'inline-flex min-h-[44px] items-center gap-2 rounded-md px-4 text-sm font-semibold';
const plain = `${button} text-gray-800 hover:bg-gray-200 dark:text-gray-200 dark:hover:bg-gray-700`;

export default function SetupFrame({ step, steps, welcome, filled, children }: {
  step: Step;
  /** Those this user has (lib/setupMore.ts). */
  steps: Step[];
  /** On the first of them, above the question. */
  welcome: ReactNode;
  filled: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const [moving, move] = useTransition();
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const at = steps.indexOf(step);
  const last = at === steps.length - 1;

  // For when they come back. If it isn't stored, they come back a step earlier.
  useEffect(() => {
    void fetch('/api/settings/setup', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ step }) }).catch(() => {});
  }, [step]);

  // The pressed button stays where it is: what is new is read out from the heading on.
  const heading = useRef<HTMLHeadingElement>(null);
  const before = useRef(step);
  useEffect(() => {
    if (before.current !== step) heading.current?.focus({ preventScroll: true });
    before.current = step;
  }, [step]);

  const unfinished = useRef<(() => Promise<boolean>) | null>(null);
  const [pending, setPending] = useState(false);
  const announce = useCallback((work: (() => Promise<boolean>) | null) => {
    unfinished.current = work;
    setPending(work !== null);
  }, []);

  const go = (to: Step) => move(() => router.push(`/welcome?step=${to}`));
  const next = async () => {
    if (unfinished.current) {
      setWorking(true);
      const done = await unfinished.current();
      setWorking(false);
      if (!done) return; // the step says why
    }
    if (last) await leave();
    else go(steps[at + 1]);
  };
  const leave = async () => {
    setWorking(true);
    setFailed(false);
    const r = await fetch('/api/settings/setup', { method: 'DELETE' }).catch(() => null);
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load: until now / led back here
    if (r?.ok) return window.location.assign('/');
    setWorking(false);
    setFailed(true);
  };

  const { title, about } = TEXT[step];
  const busy = moving || working;
  const answered = filled || pending;
  return (
    // data-setup: what sticks to the bottom of a step, and what has the focus, stays above the buttons (globals.css).
    <div data-setup className="flex min-h-dvh flex-col bg-gray-50 dark:bg-gray-900">
      <header className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 pt-3">
        <p className="flex items-center gap-2.5 font-head text-xl font-bold">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-shell-brand" />
          Concert Tracker
        </p>
        <button type="button" onClick={leave} disabled={busy} className={`${plain} -mr-4`}>Skip the setup</button>
      </header>
      <div className="mx-auto w-full max-w-3xl flex-1 px-4 pb-8 pt-4">
        <div aria-hidden="true" className="flex gap-1.5">
          {steps.map((s, i) => <span key={s} className={`h-1 flex-1 rounded-full ${i <= at ? 'bg-blue-600' : 'bg-gray-300 dark:bg-gray-700'}`} />)}
        </div>
        {at === 0 && <div className="mt-5 space-y-2 break-words">{welcome}</div>}
        <p className="mt-5 text-sm text-gray-600 dark:text-gray-400">Step {at + 1} of {steps.length}</p>
        <h1 ref={heading} tabIndex={-1} className="mt-1 text-balance text-3xl font-bold outline-none sm:text-4xl">{title}</h1>
        <p className="mb-6 mt-2 text-gray-600 dark:text-gray-400">{about}</p>
        <BeforeNext.Provider value={announce}>
          <div key={step}>{children}</div>
        </BeforeNext.Provider>
      </div>
      <footer className="sticky bottom-0 z-10 border-t border-gray-200 bg-white pb-[env(safe-area-inset-bottom)] dark:border-gray-700 dark:bg-gray-800">
        {failed && <p role="alert" className="mx-auto max-w-3xl px-4 pt-3 text-sm text-red-700 dark:text-red-400">That didn&apos;t work. Try again.</p>}
        <div className="mx-auto flex h-[4.25rem] max-w-3xl items-center justify-between gap-3 px-4">
          {at > 0 ? (
            <button type="button" onClick={() => go(steps[at - 1])} disabled={busy} className={`${plain} -ml-4`}>
              <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />Back
            </button>
          ) : <span />}
          <button type="button" onClick={next} disabled={busy} className={`${button} px-6 ${answered ? 'bg-blue-700 text-white hover:bg-blue-800 disabled:bg-gray-600' : 'border border-gray-400 bg-white text-gray-900 hover:bg-gray-50 dark:border-gray-500 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600'}`}>
            {last ? 'Show my concerts' : answered ? 'Next' : 'Skip'}
            <ArrowRight aria-hidden="true" className="h-4 w-4 flex-none" />
          </button>
        </div>
      </footer>
    </div>
  );
}
