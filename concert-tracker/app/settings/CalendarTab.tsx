'use client';

/** Settings: the calendar "Concerts" in the user's Google Calendar (#237), docs/GOOGLE_CALENDAR.md. */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import Waiting, { Busy } from '@/app/components/Waiting';
import { ProviderLogo } from '@/app/components/ProviderButtons';
import type { CalendarState } from '@/lib/googleCalendar/account';

const CONNECT = '/api/google/connect?to=calendar';
const button = 'inline-flex min-h-[44px] items-center rounded-md px-4 text-sm font-semibold';
const primary = `${button} bg-blue-700 text-white hover:bg-blue-800`;
const plain = `${button} border border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-500 dark:bg-gray-700 dark:hover:bg-gray-600`;
const danger = `${button} text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-gray-700`;
const quiet = 'text-gray-600 dark:text-gray-400';
const green = 'border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200';
const amber = 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200';
const red = 'border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200';

/** What the way back from Google says (lib/oauth/flow.ts). */
const ENDED: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: '“Concerts” is in your Google Calendar now.' },
  denied: { ok: false, text: "You didn't allow it on Google's page, so nothing was changed." },
  unticked: { ok: false, text: 'Google asked whether the app may make a calendar, and that box was left empty. Try again and tick it.' },
  other: { ok: false, text: 'You sign in here with another Google account. Pick that one, or disconnect it first (Settings, Account).' },
  taken: { ok: false, text: 'This Google account signs in as somebody else here. Disconnect it there first.' },
  refused: { ok: false, text: "Google refused: this server's app ID or secret is wrong." },
  failed: { ok: false, text: "Switching it on didn't work. Try again." },
};
const TROUBLE: Record<'retry' | 'refused' | 'gone' | 'ended', { color: string; text: string }> = {
  retry: { color: amber, text: "Google didn't answer as it should the last time. The app tries again by itself." },
  refused: { color: amber, text: "Google doesn't let the app into your calendar at the moment. The app tries again by itself." },
  gone: { color: amber, text: 'You have deleted “Concerts” in Google Calendar, so nothing gets there any more.' },
  ended: { color: red, text: "The permission is over: you took it back, or it ran out. The calendar isn't kept up to date until you allow it again." },
};
const moment = (at: number) => new Date(at * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const concerts = (n: number) => `${n} ${n === 1 ? 'concert' : 'concerts'}`;
/** While concerts are on their way there. */
const ASK_AGAIN_MS = 2000;

export default function CalendarTab({ isAdmin, ended }: { isAdmin: boolean; ended: string | null }) {
  const [state, setState] = useState<CalendarState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [end, setEnd] = useState(ended && Object.hasOwn(ENDED, ended) ? ENDED[ended] : null);

  /** What went wrong; null: nothing. */
  const send = (method: 'GET' | 'POST' | 'DELETE', query = ''): Promise<string | null> =>
    fetch(`/api/settings/calendar${query}`, { method })
      .then(async (r) => {
        const answer = await r.json();
        if (!r.ok) return answer.error;
        setState(answer);
        return null;
      })
      .catch(() => "The server didn't answer. Try again.");
  useEffect(() => {
    void send('GET').then(setError);
    // Said once: a reload, another tab and back, or a bookmark must not say it again.
    if (ended) window.history.replaceState(null, '', '/settings?tab=calendar');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const working = state?.calendar?.busy ?? false;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => void send('GET'), ASK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [working]);

  const act = async (...request: Parameters<typeof send>) => {
    setBusy(true);
    setEnd(null);
    const problem = await send(...request);
    setError(problem);
    setBusy(false);
    return problem === null;
  };
  const switchOff = async (query: string) => {
    if (await act('DELETE', query)) setLeaving(false);
  };

  const card = 'rounded-lg bg-white p-6 text-gray-900 shadow-md dark:bg-gray-800 dark:text-gray-100';
  // Allowed is not yet done: it is said once everything is there.
  const there = state?.calendar && !state.calendar.trouble && !state.calendar.busy && state.calendar.checkedAt !== null;
  const said = end && (!end.ok || there) && <p role={end.ok ? 'status' : 'alert'} className={`mb-4 rounded-md border p-4 text-sm ${end.ok ? green : red}`}>{end.text}</p>;
  const wrong = error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{error}</p>;
  if (!state) return <div className={card}>{said}{wrong || <Waiting>Loading…</Waiting>}</div>;

  const { available, account, going, calendar } = state;
  const trouble = calendar?.trouble && !working ? TROUBLE[calendar.trouble] : null;
  const over = calendar?.trouble === 'ended';
  const gone = calendar?.trouble === 'gone';
  const on = calendar && !over && !gone;
  return (
    <section aria-labelledby="calendar-title" className={card}>
      {said}
      <h2 id="calendar-title" className="text-lg font-semibold">Your concerts in Google Calendar</h2>
      <p className={`mt-1 text-sm ${quiet}`}>
        A calendar of its own, “Concerts”, with every concert you mark as Going: the venue, the line-up and a link back.
        It follows by itself when a concert moves, is no longer listed, or you change your mind.
      </p>

      {calendar && (
        <>
          {on && (
            <div className="mt-4 flex items-center gap-3 text-sm">
              <ProviderLogo id="google" />
              <p className="min-w-0">
                <span className="block break-words font-semibold">On{account && `: ${account}`}</span>
                <span className={`block ${quiet}`} aria-live="polite">
                  {working ? <Waiting isSaid={false}>Putting your concerts there…</Waiting> : `${calendar.entries > 0 ? `${concerts(calendar.entries)} in it` : going > 0 ? 'Nothing in it yet' : 'Nothing in it yet: mark a concert as Going'}.`}
                  {!working && calendar.checkedAt !== null && ` Last look: ${moment(calendar.checkedAt)}.`}
                </span>
              </p>
            </div>
          )}
          {trouble && (
            <div role="alert" className={`mt-3 rounded-md border p-4 text-sm ${trouble.color}`}>
              {trouble.text}
              {calendar.problem && (calendar.trouble === 'retry' || calendar.trouble === 'refused') && <span className="mt-1 block break-words text-xs">{calendar.problem}</span>}
            </div>
          )}
        </>
      )}
      {!available ? (
        <p className={`mt-4 text-sm ${quiet}`}>
          Google isn&apos;t set up on this server.{' '}
          {isAdmin && <Link href="/admin/settings" className="font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">Enter the app&apos;s ID and secret</Link>}
        </p>
      ) : !calendar && (
        <p className="mt-4 text-sm">
          {going > 0 && <>{concerts(going)} would be in it now. </>}
          Google asks whether the app may make a calendar and change what is in it. Your other calendars it can&apos;t see.
          {!account && ' You can also sign in here with this Google account then.'}
        </p>
      )}

      {leaving ? (
        <div role="group" aria-label="Switch it off" className="mt-4 rounded-md border border-gray-300 p-4 text-sm dark:border-gray-600">
          <p className="font-semibold">Switch it off?</p>
          <p className={`mt-1 ${quiet}`}>“Concerts” can stay in your Google Calendar as it is now, or go there too, with everything in it. The app keeps Google&apos;s permission until you disconnect Google (Settings, Account).</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => switchOff('')} disabled={busy} className={plain}>Keep the calendar there</button>
            <button type="button" onClick={() => switchOff('?calendar=1')} disabled={busy} className={danger}>Delete it there too</button>
            <button type="button" onClick={() => { setError(null); setLeaving(false); }} disabled={busy} className={plain}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {/* Not a Link: it leaves the site, and looking ahead at it would start connecting. */}
          {available && (!calendar || over) && <a href={CONNECT} className={primary}>{over ? 'Allow it again' : 'Switch it on'}</a>}
          {available && gone && <button type="button" onClick={() => act('POST')} disabled={busy || working} className={primary}>Make it again</button>}
          {on && (
            <a href={`https://calendar.google.com/calendar/r${account?.includes('@') ? `?${new URLSearchParams({ authuser: account })}` : ''}`} target="_blank" rel="noopener noreferrer" className={plain}>Open Google Calendar</a>
          )}
          {available && on && <button type="button" onClick={() => act('POST')} disabled={busy || working} className={plain}>{busy ? <Busy>Looking…</Busy> : 'Look now'}</button>}
          {calendar && <button type="button" onClick={() => { setEnd(null); setLeaving(true); }} disabled={busy} className={danger}>Switch it off</button>}
        </div>
      )}
      {wrong}
      {on && (
        <p className={`mt-4 text-xs ${quiet}`}>
          Not on your phone? Open the menu of the Google Calendar app and tick “Concerts”. A start time, a color or a reminder you set there stays, until the concert gets another date.
        </p>
      )}
    </section>
  );
}
