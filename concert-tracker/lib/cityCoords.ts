/**
 * Coordinates of new cities, from Nominatim. The ingest stores a city without any, so that no page
 * of a crawl waits for a provider; once the queue is empty this job looks them up, one a second.
 *
 * Each answer is stored at once: a run that is cut off loses nothing, the next one goes on with
 * the rest. Only "no such city" is stored as an answer without coordinates, and asked again after
 * 30 days; a failed lookup stores nothing. No transaction is open while Nominatim is asked (#130).
 *
 * Server only.
 */
import type { Prisma } from '@prisma/client';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { prisma } from '@/lib/prisma';
import { ProviderGuard } from '@/lib/providers/guard';
import { failed } from '@/lib/providers/lookup';
import { geocode, NOMINATIM } from '@/lib/providers/nominatim';
import { retryWrite } from '@/lib/retryWrite';

const RECHECK_S = 30 * 24 * 3600;
/** A city takes 1 to 2 s; a whole new country has a few hundred of them. */
const DEADLINE_S = 60 * 60;
const AT_ONCE = 100;

const nowSec = () => Math.floor(Date.now() / 1000);

/** The cities still to look up: without coordinates, and not one that Nominatim said lately it doesn't know. */
export const withoutCoords = (now: number): Prisma.CityMappingWhereInput => ({
  latitude: null,
  OR: [{ coordsCheckedAt: null }, { coordsCheckedAt: { lt: now - RECHECK_S } }],
});

/**
 * Store what came of a lookup, if it is still the city that was looked up and has no coordinates:
 * another job may have changed either meanwhile. null: it could not be written.
 */
async function store(tag: string, city: { id: number; cityNormalizedId: number }, what: string, data: Prisma.CityMappingUpdateManyMutationInput): Promise<boolean | null> {
  try {
    const { count } = await retryWrite(() => prisma.cityMapping.updateMany({ where: { id: city.id, cityNormalizedId: city.cityNormalizedId, latitude: null }, data }));
    if (count === 0) console.log(`${tag} City ${city.id} was changed by another job meanwhile: ${what} not saved`);
    return count > 0;
  } catch (e) {
    console.error(`${tag} Could not save ${what}; it is looked up again on the next run:`, e);
    return null;
  }
}

/** `only`: which ones, for the tests. */
export async function lookUpCoords(tag: string, signal?: AbortSignal, only: Prisma.CityMappingWhereInput = {}): Promise<RunResult> {
  const due = { AND: [withoutCoords(nowSec()), only] };
  const guard = await ProviderGuard.load(NOMINATIM, 'Nominatim', tag);
  let [looked, filled, unsaved, last] = [0, 0, 0, 0];

  const lookUp = async () => {
    // By id: those that a crawl adds meanwhile come at the end
    for (;;) {
      const cities = await prisma.cityMapping.findMany({
        where: { AND: [due, { id: { gt: last } }] },
        orderBy: { id: 'asc' },
        take: AT_ONCE,
        select: { id: true, cityNormalizedId: true, cityNormalized: { select: { normalizedCity: true, country: { select: { name: true } } } } },
      });
      if (cities.length === 0) return;
      for (const city of cities) {
        if (await guard.blocked(signal)) {
          guard.skip(await prisma.cityMapping.count({ where: { AND: [due, { id: { gte: city.id } }] } }));
          return;
        }
        last = city.id;
        looked++;
        const { normalizedCity, country } = city.cityNormalized;
        const result = await geocode(normalizedCity, country.name, tag, signal);
        if (!failed(result)) {
          const name = `${normalizedCity}, ${country.name}`;
          const now = nowSec();
          const saved = result.kind === 'found'
            ? await store(tag, city, `the coordinates of '${name}'`, { latitude: result.value.lat, longitude: result.value.lon, source: 'geocoded', updatedAt: now })
            : await store(tag, city, `that '${name}' was checked`, { coordsCheckedAt: now });
          if (saved === null) unsaved++;
          else if (saved && result.kind === 'found') filled++;
        }
        await guard.record(result, signal);
      }
    }
  };

  let stopped = false;
  try {
    await lookUp();
  } catch (e) {
    if (!signal?.aborted) throw e;
    stopped = true;
  }
  const problems = [unsaved > 0 && `${unsaved} answer(s) could not be saved`, guard.down && guard.problem(), stopped && 'stopped at its deadline'].filter(Boolean);
  const single = guard.down ? null : guard.problem();
  return {
    outcome: unsaved > 0 ? 'FAILED' : problems.length > 0 ? 'PARTIAL' : 'DONE',
    summary: looked > 0 || problems.length > 0 ? `${filled} of ${looked} cities got coordinates${single ? `, ${single}` : ''}` : 'every city had been looked up',
    error: problems.join('. ') || null,
  };
}

/** Look up all that are due. null: a run is at it already. */
export function fillCityCoords(): Promise<RunResult | null> {
  const tag = jobTag('coord-backfill');
  return runTask({ job: 'coords', startedBy: 'schedule', deadlineS: DEADLINE_S, tag }, (signal) => lookUpCoords(tag, signal));
}
