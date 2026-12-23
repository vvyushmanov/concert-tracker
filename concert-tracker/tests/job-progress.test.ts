/** How far a run is, and how it is said (#192, lib/jobProgress.ts).  npx tsx tests/job-progress.test.ts */
import { readFileSync } from 'fs';
import { join } from 'path';
import { duration, positionOf, readProgress, secondsLeft } from '@/lib/jobProgress';

let failed = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(ok ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
};
const said = (more = {}) => JSON.stringify({ step: 'images', n: 4, steps: 4, done: 1204, of: 5120, found: 312, ...more });

const first = readProgress(said({ done: 0, found: 0 }), null, 1000)!;
const p = readProgress(said(), first, 1600)!;
eq(positionOf(p), 'step 4 of 4, looking for images: 1,204 of 5,120 artists, 312 found', 'where it is, in words');
eq([first.since, p.since, readProgress(said({ step: 'playcounts' }), p, 1700)!.since], [1000, 1000, 1700], 'a step begins when it is first heard of');
const library = readProgress(said({ step: 'playcounts', done: 0, of: 0, found: 0 }), null, 0)!;
eq(positionOf(library), 'step 4 of 4, reading play counts from Last.fm', 'nobody knows how many yet');
eq(readProgress(said({ step: 'playcounts', done: 0 }), library, 120)!.since, 120, 'what comes before the first one says nothing about the pace');
eq(['', '{"step":', 'null', '7', said({ of: 'x' }), said({ done: -1 }), said({ step: 5 })].map((s) => readProgress(s, p, 1)), Array(7).fill(null), 'nonsense is nothing');

eq([secondsLeft(p, 1600), secondsLeft({ ...p, done: 5119 }, 1600)], [1952, 1], 'at the pace of the step so far');
eq([secondsLeft(p, 1059), secondsLeft(first, 2000), secondsLeft({ ...p, done: 5120 }, 2000)], [null, null, null], 'not in the first minute, not before the first one, not after the last');
eq([45, 2160, 4500, 7200].map(duration), ['45 s', '36 min', '1 h 15 min', '2 h'], 'how long');

// A step without its words would be shown by its name in the script
const script = readFileSync(join(__dirname, '../scripts/fetch_metadata.py'), 'utf8');
const steps = [.../^STEPS = \[(.*?)\]/m.exec(script)![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
eq(steps.length > 0 && [...steps, 'playcounts'].filter((step) => positionOf({ ...first, step, of: 0 }).endsWith(`, ${step}`)), [], 'every step of fetch_metadata.py has its words');

process.exit(failed ? 1 : 0);
