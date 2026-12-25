'use client';

/**
 * On the pages where somebody signs in with Google: you are in another app's own browser, open this page
 * in the real one (#360). A hint: the buttons below it still work.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { appOf, isEmbedded, realBrowser } from '@/lib/embeddedBrowser';

/** Null: an ordinary browser. '': some app, nobody knows which. */
function seenFromInside(): string | null {
  const { userAgent } = navigator;
  const app = appOf(userAgent) ?? (['TelegramWebviewProxy', 'TelegramWebview'].some((name) => name in window) ? 'Telegram' : null);
  if (app) return app;
  const homeScreen = window.matchMedia('(display-mode: standalone)').matches || ('standalone' in navigator && navigator.standalone === true);
  return isEmbedded(userAgent) && !homeScreen ? '' : null;
}
const never = () => () => {};

/** `userAgent`: what the browser told the server, so most of them have it without JavaScript, too. */
export default function OpenInBrowser({ userAgent }: { userAgent: string }) {
  const app = useSyncExternalStore(never, seenFromInside, () => appOf(userAgent));
  const [state, setState] = useState<'copied' | 'by hand' | null>(null);
  const [address, setAddress] = useState('');
  const [presses, setPresses] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state === 'by hand') field.current?.select();
  }, [state, presses]);
  if (app === null) return null;

  const copy = async () => {
    // Without what an attempt that failed has left in it
    const url = new URL(window.location.href);
    for (const name of ['problem', 'with']) url.searchParams.delete(name);
    setAddress(url.href);
    setState(null);
    setPresses((n) => n + 1);
    try {
      await navigator.clipboard.writeText(url.href);
      setState('copied');
    } catch {
      setState('by hand');
    }
  };
  const browser = realBrowser(userAgent);
  return (
    <section aria-labelledby="open-in-browser" className="rounded-md border border-blue-300 bg-blue-50 p-4 text-sm text-blue-950 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100">
      <h2 id="open-in-browser" className="text-base font-semibold">Open this page in {browser}</h2>
      <p className="mt-1">You see it inside {app || 'another app'}, and Google usually refuses to sign anybody in there. Press ⋯ or ⋮ at the edge of the screen and choose to open it in {browser}. Or copy the address and paste it there.</p>
      <button type="button" onClick={copy} className="mt-3 min-h-[44px] rounded-md border border-blue-700 bg-white px-4 font-semibold text-blue-800 hover:bg-blue-100 dark:border-blue-400 dark:bg-gray-800 dark:text-blue-200 dark:hover:bg-gray-700">Copy the address</button>
      <p role="status" className={state ? 'mt-2' : ''}>{state === 'copied' ? `Copied. Now paste it in ${browser}.` : state === 'by hand' ? 'The address is selected. Copy it by hand.' : ''}</p>
      {state === 'by hand' && (
        <input ref={field} readOnly aria-label="The address of this page" value={address} onFocus={(e) => e.target.select()} className="mt-2 min-h-[44px] w-full rounded-md border border-gray-400 bg-white px-3 text-base text-gray-900 dark:border-gray-500 dark:bg-gray-700 dark:text-gray-100" />
      )}
    </section>
  );
}
