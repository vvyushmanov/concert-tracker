/** How far a run is, and how it is said (#192, lib/jobProgress.ts).  npx tsx tests/job-progress.test.ts */
import { duration, positionOf, secondsLeft, type JobProgress } from '@/lib/jobProgress';

let failed = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(ok ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
};

const p: JobProgress = { step: 'images', n: 4, steps: 4, done: 1204, of: 5120, found: 312, since: 1000 };
eq(positionOf(p), 'step 4 of 4, looking for images: 1,204 of 5,120 artists, 312 found', 'where it is, in words');
eq(positionOf({ ...p, step: 'mbids', n: 1, done: 0, of: 0, found: 0 }), 'step 1 of 4, looking for artists on MusicBrainz', 'nobody knows how many yet');

eq([secondsLeft(p, 1600), secondsLeft({ ...p, done: 5119 }, 1600)], [1952, 1], 'at the pace of the step so far');
eq([secondsLeft(p, 1059), secondsLeft({ ...p, done: 0 }, 2000), secondsLeft({ ...p, done: 5120 }, 2000)], [null, null, null], 'not in the first minute, not before the first one, not after the last');
eq([45, 2160, 4500, 7200].map(duration), ['45 s', '36 min', '1 h 15 min', '2 h'], 'how long');

process.exit(failed ? 1 : 0);
