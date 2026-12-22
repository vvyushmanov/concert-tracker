/**
 * Look a city up by name (#38) through scripts/search_place.py: the same
 * rate-limited Nominatim client the other geocoding jobs use. Server only.
 */
import { jobTag } from '@/lib/jobLog';
import { runScript } from '@/lib/runScript';
import { parsePlace, type Place } from '@/lib/distance';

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
    // `--query=` keeps a name that starts with a dash from being read as an option.
    const run = await runScript('search_place.py', [`--query=${query}`], { tag: jobTag('place-search'), answers: ['PLACES_RESULT '] });
    const found = parsePlacesResult(run.answer);
    if (!found) console.error(`[place-search] no answer (${run.ended})`);
    return found ?? { outcome: 'failed', places: [] };
  } finally {
    running -= 1;
  }
}
