'use client';

/** Settings: how I can sign in (#196), docs/SIGN_IN.md: a password, Google, Spotify. */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ProviderLogo } from '@/app/components/ProviderButtons';
import type { AccountState } from '@/lib/account';

const button = 'inline-flex min-h-[44px] items-center rounded-md px-4 text-sm font-semibold';
const plain = `${button} border border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-500 dark:bg-gray-700 dark:hover:bg-gray-600`;
const danger = `${button} text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-gray-700`;
const input = 'mt-1 block min-h-[44px] w-full max-w-sm rounded-md border border-gray-400 bg-white px-3 text-base text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-gray-500 dark:bg-gray-700 dark:text-gray-100';

/** What the way back from Google says (lib/oauth/flow.ts). */
const ENDED: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Google is connected. You can sign in with it from now on.' },
  denied: { ok: false, text: "You didn't allow it on Google's page, so nothing was connected." },
  refused: { ok: false, text: "Google refused: this server's app ID or secret is wrong." },
  taken: { ok: false, text: 'This Google account signs in as somebody else here. Disconnect it there first.' },
  failed: { ok: false, text: "Connecting didn't work. Try again." },
};

export default function AccountTab({ ended }: { ended: string | null }) {
  const [state, setState] = useState<AccountState | null>(null);
  const [end, setEnd] = useState(ended && Object.hasOwn(ENDED, ended) ? ENDED[ended] : null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  /** What went wrong; null: nothing. */
  const send = (method: 'GET' | 'PATCH' | 'DELETE', body?: object): Promise<string | null> =>
    fetch('/api/settings/account', { method, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
      .then(async (r) => {
        const answer = await r.json();
        if (!r.ok) return answer.error;
        setState(answer);
        return null;
      })
      .catch(() => "The server didn't answer. Try again.")
      .finally(() => setBusy(false));
  const act = async (said: string, ...request: Parameters<typeof send>) => {
    setEnd(null);
    setBusy(true);
    const problem = await send(...request);
    setEnd(problem ? { ok: false, text: problem } : { ok: true, text: said });
    return problem === null;
  };
  useEffect(() => {
    send('GET').then((problem) => problem && setEnd({ ok: false, text: problem }));
    // Said once: a reload, another tab and back, or a bookmark must not say it again.
    if (ended) window.history.replaceState(null, '', '/settings?tab=account');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const savePassword = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { current, password } = Object.fromEntries(new FormData(e.currentTarget));
    if (await act('Your password is saved.', 'PATCH', { password, ...(current !== undefined && { current }) })) setEditing(false);
  };

  const said = end && (
    <p role={end.ok ? 'status' : 'alert'} className={`mb-4 rounded-md border p-4 text-sm ${end.ok ? 'border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200' : 'border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200'}`}>{end.text}</p>
  );
  if (!state) return <div className="rounded-lg bg-white p-6 text-gray-900 shadow-md dark:bg-gray-800 dark:text-gray-100">{said || <p className="text-sm text-gray-600 dark:text-gray-400">Loading…</p>}</div>;

  const { username, password, google, spotify } = state;
  const line = 'flex flex-wrap items-center gap-x-3 gap-y-2 py-4';
  const text = (title: string, about: string) => (
    <span className="min-w-0 flex-1 basis-48 text-sm">
      <span className="block font-semibold">{title}</span>
      <span className="block break-words text-gray-600 dark:text-gray-400">{about}</span>
    </span>
  );
  return (
    <section aria-labelledby="account-title" className="rounded-lg bg-white p-6 text-gray-900 shadow-md dark:bg-gray-800 dark:text-gray-100">
      {said}
      <h2 id="account-title" className="text-lg font-semibold">How you sign in</h2>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">As {username}. Any of these opens the same profile.</p>
      <ul className="mt-2 divide-y divide-gray-200 dark:divide-gray-700">
        <li className="py-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {text('Password', password ? 'You have one.' : 'You have none, and need none as long as one of the others is connected.')}
            {!editing && <button type="button" onClick={() => { setEnd(null); setEditing(true); }} className={plain}>{password ? 'Change password' : 'Set a password'}</button>}
          </div>
          {editing && (
            <form onSubmit={savePassword} className="mt-3 space-y-3">
              {/* For password managers: whose it is */}
              <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
              {password && (
                <label className="block text-sm font-semibold">
                  Current password
                  <input type="password" name="current" required autoComplete="current-password" className={input} />
                </label>
              )}
              <label className="block text-sm font-semibold">
                New password
                <input type="password" name="password" required minLength={8} autoComplete="new-password" aria-describedby="password-rule" className={input} />
              </label>
              <p id="password-rule" className="text-sm text-gray-600 dark:text-gray-400">At least 8 characters.</p>
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={busy} className={`${button} bg-blue-700 text-white hover:bg-blue-800`}>Save password</button>
                <button type="button" disabled={busy} onClick={() => { setEnd(null); setEditing(false); }} className={plain}>Cancel</button>
              </div>
            </form>
          )}
        </li>
        {(google.available || google.name) && (
          <li className={line}>
            <ProviderLogo id="google" />
            {text('Google', google.name ? `Connected: ${google.name}.${google.calendar ? ' It also keeps your calendar “Concerts”.' : ''}${google.drive ? ' Your backup is copied to its Google Drive.' : ''}` : 'Not connected.')}
            {google.name
              ? <button type="button" disabled={busy} onClick={() => act(`Google is disconnected.${google.calendar ? ' Your calendar “Concerts” stays there as it is now.' : ''}${google.drive ? ' The copies of your backup stay on your Google Drive, and no new ones are made.' : ''}`, 'DELETE')} className={danger}>Disconnect Google</button>
              // Not a Link: it leaves the site, and looking ahead at it would start connecting.
              : <a href="/api/google/connect" className={plain}>Connect Google</a>}
          </li>
        )}
        {(spotify.available || spotify.connected) && (
          <li className={line}>
            <ProviderLogo id="spotify" />
            {text('Spotify', spotify.name ? `Connected: ${spotify.name}` : spotify.connected ? 'Connected before one could sign in with it. Connect it again, and you can.' : 'Not connected. It also counts what you listen to.')}
            {spotify.name
              ? <Link href="/settings?tab=spotify" className={plain}>Spotify settings</Link>
              : spotify.available && <a href="/api/spotify/connect" className={plain}>{spotify.connected ? 'Connect Spotify again' : 'Connect Spotify'}</a>}
          </li>
        )}
      </ul>
    </section>
  );
}
