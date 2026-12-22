/**
 * Look a city up by name (#38) through scripts/search_place.py: the same
 * rate-limited Nominatim client the other geocoding jobs use. Server only.
 */
import { spawn } from 'child_process';
import { createLineForwarder, jobTag } from '@/lib/jobLog';
import { parsePlace, type Place } from '@/lib/distance';

const SCRIPTS_DIR = process.env.SCRIPTS_DIR ?? '/app/scripts';
const PYTHON = process.env.PYTHON_BIN ?? 'python3';
/** Python's start, the wait for the shared request clock and one request. */
const TIMEOUT_MS = 30_000;
/** Each search is a Python process: a few at a time, the rest are told to wait. */
const MAX_RUNNING = 2;

export interface PlaceSearchResult {
  /** `busy`: too many searches at once. `paused`: Nominatim refuses requests for a while. */
  outcome: 'found' | 'not_found' | 'paused' | 'failed' | 'busy';
  places: Place[];
}

let running = 0;

/** The answer line of search_place.py, wherever it is in the output; null when there is none. */
export function parsePlacesResult(stdout: string): PlaceSearchResult | null {
  const line = stdout.split('\n').find((l) => l.startsWith('PLACES_RESULT '));
  if (!line) return null;
  try {
    const { outcome, places } = JSON.parse(line.slice('PLACES_RESULT '.length));
    if (!['found', 'not_found', 'paused', 'failed'].includes(outcome) || !Array.isArray(places)) return null;
    return { outcome, places: places.map(parsePlace).filter((p): p is Place => p !== null) };
  } catch {
    return null;
  }
}

export async function searchPlaces(query: string): Promise<PlaceSearchResult> {
  if (running >= MAX_RUNNING) return { outcome: 'busy', places: [] };
  running += 1;
  try {
    return await new Promise<PlaceSearchResult>((resolve) => {
      // `--query=` keeps a name that starts with a dash from being read as an option.
      const proc = spawn(PYTHON, ['-u', `${SCRIPTS_DIR}/search_place.py`, `--query=${query}`], { cwd: SCRIPTS_DIR });
      let out = '';
      const log = createLineForwarder(jobTag('place-search'), { skip: (l) => l.startsWith('PLACES_RESULT ') });
      const timer = setTimeout(() => proc.kill('SIGKILL'), TIMEOUT_MS);
      proc.stdout.on('data', (d) => (out += d));
      proc.stderr.on('data', (d) => log.push(d.toString()));
      const done = () => {
        clearTimeout(timer);
        log.end();
        resolve(parsePlacesResult(out) ?? { outcome: 'failed', places: [] });
      };
      proc.on('error', (e) => {
        console.error('[place-search] could not start:', e);
        done();
      });
      proc.on('close', done);
    });
  } finally {
    running -= 1;
  }
}
