'use client';

/** Settings: the connection to Spotify (#165), docs/SPOTIFY.md. What it counts, and what is wrong with it if something is. */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import Waiting, { Busy } from '@/app/components/Waiting';
import type { SpotifyState } from '@/lib/spotify/account';
import SpotifyHistory from './SpotifyHistory';

const CONNECT = '/api/spotify/connect';
const button = 'inline-flex min-h-[44px] items-center rounded-md px-4 text-sm font-semibold';
const plain = `${button} border border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-500 dark:bg-gray-700 dark:hover:bg-gray-600`;
const danger = `${button} text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-gray-700`;

/** What the way back from Spotify says (lib/oauth/flow.ts). */
const ENDED: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Spotify is connected.' },
  taken: { ok: false, text: 'This Spotify account signs in as somebody else here. Disconnect it there first.' },
  denied: { ok: false, text: "You didn't allow it on Spotify's page, so nothing was connected." },
  refused: { ok: false, text: "Spotify refused the connection. Either your account isn't on the list of people who may use this server's app, or the app's ID or secret is wrong." },
  failed: { ok: false, text: "Connecting didn't work. Try again." },
};

const day = (at: number) => new Date(at * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const moment = (at: number) => new Date(at * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const SOON = 14 * 86_400;

export default function SpotifyTab({ isAdmin, ended }: { isAdmin: boolean; ended: string | null }) {
  const [state, setState] = useState<SpotifyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [unfollow, setUnfollow] = useState(false);
  const [asking, setAsking] = useState(false);
  const [end, setEnd] = useState(ended && Object.hasOwn(ENDED, ended) ? ENDED[ended] : null);

  const send = (method: 'GET' | 'PATCH' | 'DELETE', query = '', body?: object) =>
    fetch(`/api/settings/spotify${query}`, { method, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }).then(async (r) => {
      if (r.status === 409) return setError((await r.json()).error); // their only way to sign in
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setState(await r.json());
    });
  useEffect(() => {
    send('GET').catch(() => setError("Couldn't ask for the state of Spotify. Reload the page."));
    // Said once: a reload, another tab and back, or a bookmark must not say it again.
    if (ended) window.history.replaceState(null, '', '/settings?tab=spotify');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (what: () => Promise<void>, failed: string) => {
    setBusy(true);
    setError(null);
    setEnd(null);
    await what().catch(() => setError(failed));
    setBusy(false);
  };
  const set = (what: object) => act(() => send('PATCH', '', what), "Couldn't save that. Try again.");
  const disconnect = (data: boolean, follows = false) => act(async () => {
    await send('DELETE', data ? `?data=1${follows ? '&follows=1' : ''}` : '');
    setLeaving(false);
  }, "Couldn't disconnect. Try again.");

  const said = end && (
    <p role={end.ok ? 'status' : 'alert'} className={`mb-4 rounded-md border p-4 text-sm ${end.ok ? 'border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200' : 'border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200'}`}>{end.text}</p>
  );
  if (!state) return <div className="rounded-lg bg-white p-6 text-gray-900 shadow-md dark:bg-gray-800 dark:text-gray-100">{error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p> : <Waiting>Loading…</Waiting>}</div>;

  const { available, account, plays, onlyFromSpotify } = state;
  const switches = account && account.trouble !== 'ended' && !account.lacks;
  const checkbox = (label: string, about: string, checked: boolean, change: (on: boolean) => void) => (
    <label className="-mx-2 mt-2 flex min-h-[44px] cursor-pointer items-start gap-3 rounded-md px-2 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-700/50">
      <input type="checkbox" checked={checked} disabled={busy} onChange={(e) => change(e.target.checked)} className="mt-0.5 h-5 w-5 flex-none accent-blue-600" />
      <span className="text-sm">
        <span className="block font-semibold">{label}</span>
        <span className="block text-gray-600 dark:text-gray-400">{about}</span>
      </span>
    </label>
  );
  const stored = plays && `${plays.count.toLocaleString('en-US')} ${plays.count === 1 ? 'play' : 'plays'} since ${day(plays.from)}`;
  return (
    <section aria-labelledby="spotify-title" className="rounded-lg bg-white p-6 text-gray-900 shadow-md dark:bg-gray-800 dark:text-gray-100">
      {said}
      <h2 id="spotify-title" className="text-lg font-semibold">What you listen to on Spotify</h2>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
        Counted for the artists you follow: your list is sorted by it. Spotify remembers only
        your last 50 plays, so this counts from the day you connect it, or from the start with your history file.
        Whom you play a lot and don&apos;t follow is suggested under Artists when they have concerts in your countries.
        {(!account || account.signsIn) && ' Once connected, you can also sign in with it.'}
      </p>

      {account && (
        <>
          <p className="mt-4 text-sm">
            <span className="block font-semibold">Connected: {account.name}</span>
            <span className="block text-gray-600 dark:text-gray-400">{stored ? `${stored}.` : 'Nothing played yet.'}{account.checkedAt !== null && ` Last look: ${moment(account.checkedAt)}.`}</span>
          </p>
          {account.trouble === 'ended' ? (
            <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
              The connection is over: you took the permission back, or it ran out. Nothing is counted until you connect again.
            </p>
          ) : account.trouble && account.collectPlays ? (
            <p role="alert" className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
              {account.trouble === 'refused' ? 'Spotify gives out nothing at the moment. The app asks again once a day.' : "Spotify didn't answer the last time. The app asks again soon."}
              {account.problem && <span className="mt-1 block text-xs">{account.problem}</span>}
            </p>
          // eslint-disable-next-line react-hooks/purity -- only the browser draws this: the state is asked for once the page is on screen
          ) : account.until * 1000 - Date.now() < SOON * 1000 ? (
            <p role="alert" className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">Spotify ends this connection on {day(account.until)}. Connect again before that.</p>
          ) : null}
          {account.gap && (
            <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">Some plays between {moment(account.gap.from)} and {moment(account.gap.to)} may be missing: there were more of them than Spotify remembers.</p>
          )}
          {!account.signsIn && account.trouble !== 'ended' && (
            <p className="mt-3 rounded-md border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100">
              Connect again to sign in with Spotify: you connected it before that was possible.
            </p>
          )}
          {account.lacks && account.trouble !== 'ended' && (
            <p className="mt-3 rounded-md border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100">
              Connect again to add artists from Spotify and to keep both lists in step: when you connected, the app didn&apos;t ask for that yet.
            </p>
          )}
          {account.trouble !== 'ended' && checkbox('Count what I listen to', `Looks every half hour. The connection lasts until ${day(account.until)}; connecting again makes it longer.`, account.collectPlays, (on) => set({ collectPlays: on }))}
          {switches && checkbox('Follow here whom I start to follow on Spotify', 'Looks once a day. Whom you follow there already you pick yourself.', account.follows.pull, (on) => set({ pullFollows: on }))}
          {switches && checkbox('Follow on Spotify whom I follow here', 'New ones once a day. Nobody is ever unfollowed there.', account.follows.push, (on) => (on && account.follows.toPush > 0 ? setAsking(true) : set({ pushFollows: on })))}
          {asking && (
            <div role="group" aria-label="Follow them on Spotify" className="mt-2 rounded-md border border-gray-300 p-4 text-sm dark:border-gray-600">
              <p className="font-semibold">Follow up to {account.follows.toPush.toLocaleString('en-US')} {account.follows.toPush === 1 ? 'artist' : 'artists'} on Spotify now?</p>
              <p className="mt-1 text-gray-600 dark:text-gray-400">Everybody you follow here and not there yet. The app can&apos;t take that back: on Spotify you would unfollow them one by one.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => set({ pushFollows: true }).then(() => setAsking(false))} className={plain}>{busy ? <Busy>Following…</Busy> : 'Follow them there'}</button>
                <button type="button" disabled={busy} onClick={() => setAsking(false)} className={plain}>Cancel</button>
              </div>
            </div>
          )}
          {switches && (account.follows.pull || account.follows.push) && (account.follows.problem
            ? <p role="alert" className="mt-2 text-sm text-amber-900 dark:text-amber-200">The two lists couldn&apos;t be compared: {account.follows.problem}. The app tries again tomorrow.</p>
            : account.follows.checkedAt !== null && <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">Lists compared: {moment(account.follows.checkedAt)}.</p>)}
        </>
      )}

      {!account && stored && <p className="mt-4 text-sm">Not connected. {stored} are kept and still counted.</p>}
      {!available && (
        <p className="mt-4 text-sm text-gray-600 dark:text-gray-400">
          Spotify isn&apos;t set up on this server.{' '}
          {isAdmin && <Link href="/admin/settings" className="font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">Enter the app&apos;s ID and secret</Link>}
        </p>
      )}

      {leaving ? (
        <div role="group" aria-label="Disconnect Spotify" className="mt-4 rounded-md border border-gray-300 p-4 text-sm dark:border-gray-600">
          <p className="font-semibold">Disconnect Spotify?</p>
          <p className="mt-1 text-gray-600 dark:text-gray-400">{stored ? `${stored} can stay and be counted, or go too.` : 'Nothing was counted yet.'}</p>
          {onlyFromSpotify > 0 && checkbox(`With the plays, also unfollow the ${onlyFromSpotify === 1 ? 'artist' : `${onlyFromSpotify} artists`} I took from Spotify`, 'Not your favorites, and not whom you have followed here yourself since.', unfollow, setUnfollow)}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => disconnect(false)} disabled={busy} className={plain}>{stored ? 'Keep the plays' : 'Disconnect'}</button>
            {(stored || onlyFromSpotify > 0) && <button type="button" onClick={() => disconnect(true, unfollow)} disabled={busy || (!stored && !unfollow)} className={danger}>{unfollow ? 'Delete and unfollow' : 'Delete the plays'}</button>}
            <button type="button" onClick={() => setLeaving(false)} disabled={busy} className={plain}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {/* Not a Link: it leaves the site, and looking ahead at it would start connecting. */}
          {available && <a href={CONNECT} className={account && account.trouble !== 'ended' ? plain : `${button} bg-blue-700 text-white hover:bg-blue-800`}>{account ? 'Connect again' : 'Connect Spotify'}</a>}
          {account && account.trouble !== 'ended' && <Link href="/artists/spotify" className={plain}>Add artists from Spotify</Link>}
          {account && <button type="button" onClick={() => { setUnfollow(false); setLeaving(true); }} disabled={busy} className={danger}>Disconnect</button>}
          {!account && stored && <button type="button" onClick={() => disconnect(true)} disabled={busy} className={danger}>Delete the plays</button>}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{error}</p>}
      <SpotifyHistory file={state.file} onLoaded={setState} />
    </section>
  );
}
