'use client';

/** The button that refreshes the metadata of all artists, how far the run at work is, and how the last one ended (#192). */
import { useCallback, useEffect, useState } from 'react';
import type { JobOutcome } from '@prisma/client';
import { countOf, duration, secondsLeft, stepOf } from '@/lib/jobProgress';
import type { RefreshState } from '@/lib/metadataJobs';

const REFRESH = '/api/admin/metadata/refresh';
/** How often to ask: while one runs, and else, since the server starts some by itself. */
const BUSY_MS = 5_000;
const IDLE_MS = 30_000;

const OUTCOME: Record<JobOutcome, { text: string; color: string }> = {
  RUNNING: { text: 'Running', color: '' },
  DONE: { text: 'Done', color: 'text-green-800 dark:text-green-200' },
  PARTIAL: { text: 'Partly done', color: 'text-amber-800 dark:text-amber-200' },
  FAILED: { text: 'Failed', color: 'text-red-700 dark:text-red-400' },
  INTERRUPTED: { text: 'Interrupted by a restart of the server', color: 'text-amber-800 dark:text-amber-200' },
};
/** Each browser draws it in its own way, unless told. */
const BAR = 'mt-2 block h-2 w-full appearance-none overflow-hidden rounded-full bg-gray-200 indeterminate:animate-pulse indeterminate:bg-blue-300 dark:bg-gray-600 dark:indeterminate:bg-blue-700 '
  + '[&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-blue-600 [&::-moz-progress-bar]:bg-blue-600 [&:indeterminate::-moz-progress-bar]:bg-transparent';
const upper = (s: string) => s[0].toUpperCase() + s.slice(1);
const ago = (seconds: number) => (seconds < 60 ? 'just now' : `${duration(seconds)} ago`);

function Running({ run, now }: { run: NonNullable<RefreshState['running']>; now: number }) {
  const { progress: p, stopsAt } = run;
  const left = p && secondsLeft(p, now);
  const tooLong = left !== null && stopsAt !== null && now + left > stopsAt;
  return (
    <div className="mt-4 rounded-md border border-gray-200 bg-gray-50 p-4 text-sm text-gray-700 dark:border-gray-700 dark:bg-gray-900/40 dark:text-gray-300">
      <p className="font-medium text-gray-900 dark:text-gray-100">{p ? upper(stepOf(p)) : 'Getting ready'}</p>
      {/* Without a value it pulses: nobody knows how many there are */}
      <progress aria-label="This step" className={BAR} {...(p && p.of > 0 && { value: p.done, max: p.of })} />
      {p && countOf(p) && (
        <p className="mt-2">
          {countOf(p)}.
          {left !== null && ` About ${duration(left)} left${p.n < p.steps ? ' in this step' : ''}.`}
          {tooLong && ` It will be stopped in ${duration(Math.max(0, stopsAt - now))}, and the next one goes on from there.`}
        </p>
      )}
      <p className="mt-1 text-gray-600 dark:text-gray-400">
        {run.all ? '' : 'For one artist or one user only. '}
        Started {run.startedBy === 'user' ? '' : 'by the server '}{ago(now - run.startedAt)}. You can leave this page.
      </p>
    </div>
  );
}

function Last({ run, now }: { run: NonNullable<RefreshState['last']>; now: number }) {
  const { text, color } = OUTCOME[run.outcome];
  return (
    <div className="mt-4 break-words text-sm text-gray-600 dark:text-gray-400">
      <p>
        Last refresh: <span className={`font-medium ${color}`}>{text}</span>
        {run.finishedAt === null ? `, started ${ago(now - run.startedAt)}. What it found is kept: the next one goes on from there.`
          : ` ${ago(now - run.finishedAt)}, took ${duration(Math.max(0, run.finishedAt - run.startedAt))}`}
      </p>
      {run.summary && <p className="mt-1">{run.summary}</p>}
      {run.error && <p className="mt-1 text-red-700 dark:text-red-400">{run.error}</p>}
    </div>
  );
}

/** A provider that doesn't answer, or has had enough of us. */
function Paused({ name, until, reason }: RefreshState['paused'][number]) {
  const when = new Date(until * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <p className="mt-3 break-words text-sm text-amber-800 dark:text-amber-200">
      <span className="font-medium">{name} is paused until {when}</span> ({reason}). What only {name} has comes with a refresh after that.
    </p>
  );
}

export default function MetadataRefresh() {
  const [state, setState] = useState<RefreshState | null>(null);
  const [starting, setStarting] = useState(false);
  const [newerPhotos, setNewerPhotos] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = !!state?.running;

  const load = useCallback(
    () =>
      fetch(REFRESH)
        .catch(() => null) // the server restarts: what was known stays on the page
        .then(async (r) => {
          if (r?.ok) setState(await r.json());
        }),
    []
  );
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const id = setInterval(load, running ? BUSY_MS : IDLE_MS);
    return () => clearInterval(id);
  }, [load, running]);

  const start = async () => {
    setStarting(true);
    setError(null);
    const r = await fetch(REFRESH, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ newerPhotos }),
    }).catch(() => null);
    // 409: one runs already, and that is what the page shows now
    if (!r?.ok && r?.status !== 409) setError("The refresh couldn't be started. Try again.");
    else setNewerPhotos(false);
    await load();
    setStarting(false);
  };

  return (
    <section aria-labelledby="maintenance-h" className="mt-6 rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
      <h2 id="maintenance-h" className="mb-2 text-2xl font-semibold text-gray-900 dark:text-gray-100">Maintenance</h2>
      <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">
        Looks up what is missing for <strong>all</strong> artists: MusicBrainz IDs, Spotify IDs and images. The server does this by
        itself after a crawl that brought new concerts, and for artists somebody has just followed. It can take hours: MusicBrainz
        answers about one question a second.
      </p>
      <label className="mb-4 flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300">
        <input type="checkbox" checked={newerPhotos} onChange={(e) => setNewerPhotos(e.target.checked)} disabled={running || starting} className="mt-0.5 h-4 w-4 flex-none" />
        <span>
          Also ask for newer versions of the photos from Spotify
          <span className="block text-gray-600 dark:text-gray-400">Spotify answers for some 650 artists a day, so this takes days. Artists without a photo come first.</span>
        </span>
      </label>
      <button
        type="button"
        onClick={start}
        disabled={running || starting}
        className="rounded-md bg-blue-600 px-6 py-2 text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-600"
      >
        {running ? 'Refreshing…' : 'Refresh all artist metadata'}
      </button>
      {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{error}</p>}
      {state?.running ? <Running run={state.running} now={state.now} /> : state?.last && <Last run={state.last} now={state.now} />}
      {state?.paused.map((pause) => <Paused key={pause.name} {...pause} />)}
    </section>
  );
}
