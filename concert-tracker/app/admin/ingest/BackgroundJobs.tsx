import type { JobOutcome, JobRun } from '@prisma/client';
import type { JobStatus } from '@/lib/jobHealth';
import { duration, positionOf } from '@/lib/jobProgress';
import type { Job } from '@/lib/jobRuns';
import Ago from './Ago';

const NAME: Record<Job, string> = {
  metadata: 'Artist metadata',
  coords: 'City coordinates',
  'look-again': 'Pages of found concerts',
  delisted: 'Vanished concerts',
  duplicates: 'Duplicates',
  news: 'Messages to users',
  'data-sanity': 'Data check',
  flights: 'Flights',
  spotify: 'Plays from Spotify',
  calendar: 'Google Calendars',
  'entry-rules': 'Entry rules for visas',
  'drive-backup': 'Backups to Google Drive',
  cities: 'Cities',
  search: 'Concert search',
  'exchange-rates': 'Exchange rates',
};
const OUTCOME: Record<JobOutcome, { text: string; color: string }> = {
  RUNNING: { text: 'Running', color: '' },
  DONE: { text: 'Done', color: 'text-green-800 dark:text-green-200' },
  PARTIAL: { text: 'Partly done', color: 'text-amber-800 dark:text-amber-200' },
  FAILED: { text: 'Failed', color: 'text-red-700 dark:text-red-400' },
  INTERRUPTED: { text: 'Interrupted', color: 'text-amber-800 dark:text-amber-200' },
};
const WAITING: Partial<Record<Job, (n: number) => string>> = {
  metadata: (n) => `${n} ${n === 1 ? 'artist' : 'artists'} not looked up yet`,
  coords: (n) => `${n} ${n === 1 ? 'city' : 'cities'} not looked up yet`,
};

export function LastRun({ run, now }: { run: Pick<JobRun, 'outcome' | 'startedAt' | 'finishedAt'>; now: number }) {
  const { text, color } = OUTCOME[run.outcome];
  // Nobody saw when an interrupted one ended: only when it was found
  const ended = run.outcome === 'INTERRUPTED' ? null : run.finishedAt;
  return (
    <>
      <span className={`font-medium ${color}`}>{text}</span>
      {ended === null
        ? <>, started <Ago unix={run.startedAt} now={now} /></>
        : <> <Ago unix={ended} now={now} />, took {duration(Math.max(0, ended - run.startedAt))}</>}
    </>
  );
}

/** What each job did last, and what waits for its next run. */
export default function BackgroundJobs({ jobs, now }: { jobs: JobStatus[]; now: number }) {
  return (
    <ul className="divide-y divide-gray-200 dark:divide-gray-700">
      {jobs.map(({ job, limited, last, lastGood, running, waiting }) => (
        <li key={`${job} ${limited}`} className="py-3 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <h3 className="font-medium">{limited ? 'Metadata of one artist or user' : NAME[job]}</h3>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {last ? <LastRun run={last} now={now} /> : 'No run yet'}
            </p>
          </div>
          {last?.summary && <p className="mt-1 break-words text-sm text-gray-600 dark:text-gray-400">{last.summary}</p>}
          {last?.error && <p className="mt-1 break-words text-sm text-red-700 dark:text-red-400">{last.error}</p>}
          {last && last.outcome !== 'DONE' && !limited && (
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {lastGood ? <>Last good run <Ago unix={lastGood.finishedAt ?? lastGood.startedAt} now={now} /></> : 'No good run yet'}
            </p>
          )}
          {running && (
            <p className="mt-1 text-sm font-medium text-gray-900 dark:text-gray-100">
              {running.here ? 'Running now, started' : 'The server was restarted during a run that started'} <Ago unix={running.startedAt} now={now} />
              {running.progress && `: ${positionOf(running.progress)}`}
            </p>
          )}
          {waiting !== null && waiting > 0 && <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">{WAITING[job]?.(waiting)}</p>}
        </li>
      ))}
    </ul>
  );
}
