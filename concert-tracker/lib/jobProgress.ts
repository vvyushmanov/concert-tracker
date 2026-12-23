/** How far a run of the metadata job is (#192), and how to say it. For the server and the pages. */
import type { STEPS } from '@/lib/metadata/run';

type Step = (typeof STEPS)[number];

export interface JobProgress {
  step: Step;
  /** This is step `n` of `steps`. One with nothing to do is left out. */
  n: number;
  steps: number;
  done: number;
  /** 0: nobody knows how many yet. */
  of: number;
  found: number;
  /** When the step began to count. */
  since: number;
}

const STEP: Record<Step, string> = {
  mbids: 'looking for artists on MusicBrainz',
  spotify: 'looking for them on Spotify',
  'spotify-alone': 'looking for the rest on Spotify, one by one',
  images: 'looking for images',
};

/** "step 4 of 4, looking for images" */
export const stepOf = (p: JobProgress) => `step ${p.n} of ${p.steps}, ${STEP[p.step]}`;
const number = (n: number) => n.toLocaleString('en-GB');
/** "1,204 of 5,120 artists, 312 found". Null: not counted. */
export const countOf = (p: JobProgress) => (p.of > 0 ? `${number(p.done)} of ${number(p.of)} artists, ${number(p.found)} found` : null);
/** Both in a line. */
export const positionOf = (p: JobProgress) => [stepOf(p), countOf(p)].filter(Boolean).join(': ');

/** Seconds the step will still take at its own pace, at least one. Null: too early to say, or done. */
export function secondsLeft(p: JobProgress, now: number): number | null {
  const spent = now - p.since;
  return spent < 60 || p.done === 0 || p.done >= p.of ? null : Math.ceil((spent / p.done) * (p.of - p.done));
}

/** 45 → "45 s", 2160 → "36 min", 4500 → "1 h 15 min", 7200 → "2 h" */
export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return [hours && `${hours} h`, (minutes % 60 || !hours) && `${minutes % 60} min`].filter(Boolean).join(' ');
}
