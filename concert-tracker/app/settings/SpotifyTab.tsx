'use client';

/** Settings: the connection to Spotify (#165), docs/SPOTIFY.md. What it counts, and what is wrong with it if something is. */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { SpotifyState } from '@/lib/spotify/account';

const CONNECT = '/api/spotify/connect';
const button = 'inline-flex min-h-[44px] items-center rounded-md px-4 text-sm font-semibold';
const plain = `${button} border border-gray-300 bg-white hover:bg-gray-50`;
const danger = `${button} text-red-700 hover:bg-red-50`;

/** What the way back from Spotify says (app/api/spotify/callback). */
const ENDED: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Spotify is connected.' },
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
  const [end, setEnd] = useState(ended && Object.hasOwn(ENDED, ended) ? ENDED[ended] : null);

  const send = async (method: 'GET' | 'PATCH' | 'DELETE', query = '', body?: object) => {
    const r = await fetch(`/api/settings/spotify${query}`, { method, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    setState(await r.json());
  };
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
  const collect = (on: boolean) => act(() => send('PATCH', '', { collectPlays: on }), "Couldn't save that. Try again.");
  const disconnect = (data: boolean) => act(async () => {
    await send('DELETE', data ? '?data=1' : '');
    setLeaving(false);
  }, "Couldn't disconnect. Try again.");

  const said = end && (
    <p role={end.ok ? 'status' : 'alert'} className={`mb-4 rounded-md border p-4 text-sm ${end.ok ? 'border-green-200 bg-green-50 text-green-800' : 'border-red-200 bg-red-50 text-red-800'}`}>{end.text}</p>
  );
  if (!state) return <div className="rounded-lg bg-white p-6 text-gray-900 shadow-md">{error ? <p role="alert" className="text-sm text-red-700">{error}</p> : <p className="text-sm text-gray-600">Loading…</p>}</div>;

  const { available, account, plays } = state;
  const stored = plays && `${plays.count.toLocaleString('en-US')} ${plays.count === 1 ? 'play' : 'plays'} since ${day(plays.from)}`;
  return (
    <section aria-labelledby="spotify-title" className="rounded-lg bg-white p-6 text-gray-900 shadow-md">
      {said}
      <h2 id="spotify-title" className="text-lg font-semibold">What you listen to on Spotify</h2>
      <p className="mt-1 text-sm text-gray-600">
        Counted for the artists you follow, on top of what Last.fm knew: your list is sorted by it. Spotify remembers only
        your last 50 plays, so this counts from the day you connect it.
      </p>

      {account && (
        <>
          <p className="mt-4 text-sm">
            <span className="block font-semibold">Connected: {account.name}</span>
            <span className="block text-gray-600">{stored ? `${stored}.` : 'Nothing played yet.'}{account.checkedAt !== null && ` Last look: ${moment(account.checkedAt)}.`}</span>
          </p>
          {account.trouble === 'ended' ? (
            <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              The connection is over: you took the permission back, or it ran out. Nothing is counted until you connect again.
            </p>
          ) : account.trouble && account.collectPlays ? (
            <p role="alert" className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              {account.trouble === 'refused' ? 'Spotify gives out nothing at the moment. The app asks again once a day.' : "Spotify didn't answer the last time. The app asks again soon."}
              {account.problem && <span className="mt-1 block text-xs">{account.problem}</span>}
            </p>
          ) : account.until * 1000 - Date.now() < SOON * 1000 ? (
            <p role="alert" className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Spotify ends this connection on {day(account.until)}. Connect again before that.</p>
          ) : null}
          {account.gap && (
            <p className="mt-3 text-sm text-gray-600">Some plays between {moment(account.gap.from)} and {moment(account.gap.to)} may be missing: there were more of them than Spotify remembers.</p>
          )}
          {account.trouble !== 'ended' && (
            <label className="-mx-2 mt-2 flex min-h-[44px] cursor-pointer items-start gap-3 rounded-md px-2 py-2.5 hover:bg-gray-50">
              <input type="checkbox" checked={account.collectPlays} disabled={busy} onChange={(e) => collect(e.target.checked)} className="mt-0.5 h-5 w-5 flex-none accent-blue-600" />
              <span className="text-sm">
                <span className="block font-semibold">Count what I listen to</span>
                <span className="block text-gray-600">Looks every half hour. The connection lasts until {day(account.until)}; connecting again makes it longer.</span>
              </span>
            </label>
          )}
        </>
      )}

      {!account && stored && <p className="mt-4 text-sm">Not connected. {stored} are kept and still counted.</p>}
      {!available && (
        <p className="mt-4 text-sm text-gray-600">
          Spotify isn&apos;t set up on this server.{' '}
          {isAdmin && <Link href="/admin/settings" className="font-medium text-blue-700 underline underline-offset-2">Enter the app&apos;s ID and secret</Link>}
        </p>
      )}

      {leaving ? (
        <div role="group" aria-label="Disconnect Spotify" className="mt-4 rounded-md border border-gray-300 p-4 text-sm">
          <p className="font-semibold">Disconnect Spotify?</p>
          <p className="mt-1 text-gray-600">{stored ? `${stored} can stay and be counted, or go too: then the numbers are Last.fm's again.` : 'Nothing was counted yet.'}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => disconnect(false)} disabled={busy} className={plain}>{stored ? 'Keep the plays' : 'Disconnect'}</button>
            {stored && <button type="button" onClick={() => disconnect(true)} disabled={busy} className={danger}>Delete the plays</button>}
            <button type="button" onClick={() => setLeaving(false)} disabled={busy} className={plain}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {/* Not a Link: it leaves the site, and looking ahead at it would start connecting. */}
          {available && <a href={CONNECT} className={account && account.trouble !== 'ended' ? plain : `${button} bg-blue-700 text-white hover:bg-blue-800`}>{account ? 'Connect again' : 'Connect Spotify'}</a>}
          {account && <button type="button" onClick={() => setLeaving(true)} disabled={busy} className={danger}>Disconnect</button>}
          {!account && stored && <button type="button" onClick={() => disconnect(true)} disabled={busy} className={danger}>Delete the plays</button>}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    </section>
  );
}
