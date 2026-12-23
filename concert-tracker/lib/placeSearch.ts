/**
 * Look a city up by name (#38). A search shares Nominatim's one request a second, and its pause,
 * with the job that looks up new cities, so it never adds to a block that is already on. Server only.
 */
import type { Place } from '@/lib/distance';
import { jobTag } from '@/lib/jobLog';
import { ProviderGuard } from '@/lib/providers/guard';
import { NOMINATIM, searchNominatim } from '@/lib/providers/nominatim';

/** They wait for each other: the last of these does so for 5 s. The rest are told to try again. */
const MAX_AT_ONCE = 5;

export interface PlaceSearchResult {
  /** `busy`: too many searches at once. `paused`: Nominatim refuses requests for a while. */
  outcome: 'found' | 'not_found' | 'paused' | 'failed' | 'busy';
  places: Place[];
}

let running = 0;

export async function searchPlaces(query: string): Promise<PlaceSearchResult> {
  if (running >= MAX_AT_ONCE) return { outcome: 'busy', places: [] };
  running += 1;
  try {
    const tag = jobTag('place-search');
    const guard = await ProviderGuard.load(NOMINATIM, 'Nominatim', tag);
    if (await guard.blocked(undefined, false)) return { outcome: 'paused', places: [] };
    const result = await searchNominatim(query);
    await guard.record(result, undefined, false);
    if (result.kind === 'found') return { outcome: 'found', places: result.value };
    if (result.kind === 'not_found') return { outcome: 'not_found', places: [] };
    console.warn(`${tag} failed: ${result.detail}`);
    return { outcome: guard.until === null ? 'failed' : 'paused', places: [] };
  } finally {
    running -= 1;
  }
}
