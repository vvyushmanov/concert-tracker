'use client';

/**
 * Invitation links (#196), docs/SIGN_IN.md: whoever opens one joins with their Google or Spotify account.
 * On the Friends page everybody has their own (#227), on the Users page an admin has `everybody`'s.
 */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import { Check, Copy, LinkIcon, Share2 } from 'lucide-react';
import { useBrowserValue } from '@/lib/useBrowserValue';

interface State {
  invites: { id: number; expiresAt: number; by: string }[];
  providers: string[];
}
const button = 'inline-flex min-h-[44px] items-center gap-2 rounded-md px-4 text-sm font-semibold disabled:opacity-60';
const plain = `${button} border border-gray-300 bg-white text-gray-900 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600`;

/** `available`: with what somebody can join here, for the first paint, so the card doesn't come and go. */
export default function Invites({ isAdmin, available, everybody = false }: { isAdmin: boolean; available: string[]; everybody?: boolean }) {
  const [state, setState] = useState<State | null>(null);
  /** The new one. Its link is nowhere else, so it stays until another one is made or it stops working. */
  const [made, setMade] = useState<{ id: number; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const canShare = useBrowserValue(() => typeof navigator.share === 'function', false);
  const [error, setError] = useState<string | null>(null);
  /** From the start: the first question is on its way. */
  const [busy, setBusy] = useState(true);

  const send = (method: 'GET' | 'POST' | 'DELETE', id?: number) => {
    const query = new URLSearchParams({ ...(everybody && { all: '1' }), ...(id !== undefined && { id: String(id) }) });
    return fetch(`/api/invites?${query}`, { method })
      .then(async (r) => {
        if (!r.ok && r.status !== 409) throw new Error(`HTTP ${r.status}`);
        const { made: created, error: refused, ...answer } = await r.json();
        setState(answer);
        if (refused) setError(refused);
        if (created) {
          setMade(created);
          setCopied(false);
        } else setMade((shown) => (answer.invites.some(({ id }: { id: number }) => id === shown?.id) ? shown : null));
      })
      .catch(() => setError("That didn't work. Try again."))
      .finally(() => setBusy(false));
  };
  const press = (method: 'POST' | 'DELETE', id?: number) => {
    setBusy(true);
    setError(null);
    send(method, id);
  };
  useEffect(() => {
    send('GET');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, at the start
  }, []);

  const url = made?.url;
  const copy = async () => {
    // Without https there is no clipboard. The field is selected then, to copy it by hand.
    document.querySelector<HTMLInputElement>('#invite-url')?.select();
    try {
      await navigator.clipboard.writeText(url!);
      setCopied(true);
    } catch {
      setError('The link is selected. Copy it by hand.');
    }
  };

  const providers = state?.providers ?? available;
  const google = providers.includes('google');
  const nobodyCould = providers.length === 0;
  // Only an admin can do something about it.
  if (nobodyCould && !isAdmin) return null;
  return (
    <section aria-labelledby="invites-title" className="rounded-lg bg-white p-6 text-gray-900 shadow-md dark:bg-gray-800 dark:text-gray-100">
      <h2 id="invites-title" className="text-lg font-semibold">Invite somebody</h2>
      <p className="mt-1 max-w-2xl text-sm text-gray-600 dark:text-gray-300">
        Not here yet? Send them a link. They join with their {google ? 'Google' : 'Spotify'} account and are your friend at once.
        {!google && !nobodyCould && ' Spotify lets in only the few people whom this server’s owner has put on a list there.'}
        {everybody && google && providers.includes('spotify') && ' Spotify works too, for the few people on the list of your Spotify app.'}
      </p>
      {nobodyCould ? (
        <p className="mt-4 text-sm">
          This server has no app at Google or Spotify yet, so nobody could join. Enter one in the{' '}
          <Link href="/admin/settings" className="font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">global settings</Link>.
        </p>
      ) : (
        <button type="button" disabled={busy || (!state && !error)} onClick={() => press('POST')} className={`${button} mt-4 bg-blue-700 text-white hover:bg-blue-800`}>
          <LinkIcon aria-hidden="true" className="h-4 w-4 flex-none" />
          {url ? 'Create another link' : 'Create an invitation link'}
        </button>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
      {url && (
        <div className="mt-4 rounded-md border border-green-200 bg-green-50 p-4 dark:border-green-800 dark:bg-green-950">
          <label htmlFor="invite-url" className="block text-sm font-semibold text-green-900 dark:text-green-100">Your new link</label>
          <div className="mt-2 flex flex-wrap gap-2">
            <input id="invite-url" readOnly value={url} onFocus={(e) => e.target.select()} className="min-h-[44px] min-w-0 flex-1 basis-64 rounded-md border border-gray-400 bg-white px-3 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100" />
            <button type="button" onClick={copy} className={plain}>
              {copied ? <Check aria-hidden="true" className="h-4 w-4 flex-none" /> : <Copy aria-hidden="true" className="h-4 w-4 flex-none" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            {/* Not inside the button: it would have no name then. */}
            <span role="status" className="sr-only">{copied && 'The link is copied.'}</span>
            {canShare && (
              // Closing the phone's list of apps is no error
              <button type="button" onClick={() => navigator.share({ title: 'Concert Tracker', url }).catch(() => {})} className={plain}>
                <Share2 aria-hidden="true" className="h-4 w-4 flex-none" />Share
              </button>
            )}
          </div>
          <p className="mt-2 text-sm text-green-900 dark:text-green-100">It works once, for seven days. Copy it now: it isn&apos;t shown again.</p>
        </div>
      )}
      {state && state.invites.length > 0 && (
        <>
          <h3 className="mt-6 text-sm font-semibold">Links not used yet</h3>
          <ul className="mt-1 divide-y divide-gray-200 dark:divide-gray-700">
            {state.invites.map(({ id, expiresAt, by }) => (
              <li key={id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1 text-sm">
                <span className="min-w-0 break-words text-gray-600 dark:text-gray-300">{everybody ? `By ${by}, works` : 'Works'} until {format(expiresAt * 1000, 'd MMMM, HH:mm')}</span>
                <button type="button" disabled={busy} onClick={() => press('DELETE', id)} className={`${button} -ml-4 text-red-700 hover:bg-red-50 sm:ml-0 dark:text-red-300 dark:hover:bg-gray-700`}>Take back</button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
