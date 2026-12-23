/** How far a run of a background job is (#192), and how to say it. For the server and the pages. */
export interface JobProgress {
  /** Its name in the script: STEP. */
  step: string;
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

const STEP: Record<string, string> = {
  mbids: 'looking for artists on MusicBrainz',
  spotify: 'looking for them on Spotify',
  'spotify-alone': 'looking for the rest on Spotify, one by one',
  images: 'looking for images',
  playcounts: 'reading play counts from Last.fm',
};

/** What a script said (JobProgress in scripts/utils/job_result.py), after `before`. Null: nothing one can use. */
export function readProgress(said: string, before: JobProgress | null, now: number): JobProgress | null {
  let p: Partial<Record<keyof JobProgress, unknown>> | null;
  try {
    p = JSON.parse(said);
  } catch {
    return null;
  }
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  if (typeof p?.step !== 'string' || !count(p.n) || !count(p.steps) || !count(p.done) || !count(p.of) || !count(p.found)) return null;
  const { step, n, steps, done, of, found } = p as JobProgress;
  return { step, n, steps, done, of, found, since: before?.step === step && before.of === of ? before.since : now };
}

/** "step 4 of 4, looking for images" */
export const stepOf = (p: JobProgress) => `step ${p.n} of ${p.steps}, ${STEP[p.step] ?? p.step}`;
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
